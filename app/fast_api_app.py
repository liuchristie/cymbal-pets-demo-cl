# Copyright 2026 Google LLC
#
# Licensed under the Apache License, Version 2.0 (the "License");
# you may not use this file except in compliance with the License.
# You may obtain a copy of the License at
#
#     https://www.apache.org/licenses/LICENSE-2.0
#
# Unless required by applicable law or agreed to in writing, software
# distributed under the License is distributed on an "AS IS" BASIS,
# WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
# See the License for the specific language governing permissions and
# limitations under the License.

import os
import uuid
import requests
from typing import Optional
from dotenv import load_dotenv

load_dotenv()

import google.auth
import google.auth.transport.requests
import json
from fastapi import FastAPI, HTTPException, Header
from fastapi.staticfiles import StaticFiles
from fastapi.responses import StreamingResponse

from google.cloud import logging as google_cloud_logging
from pydantic import BaseModel

from app.app_utils.telemetry import setup_telemetry
from app.app_utils.typing import Feedback

setup_telemetry()
_, project_id = google.auth.default()
logging_client = google_cloud_logging.Client()
logger = logging_client.logger(__name__)
allow_origins = (
    os.getenv("ALLOW_ORIGINS", "").split(",") if os.getenv("ALLOW_ORIGINS") else None
)

# Artifact bucket for ADK (created by Terraform, passed via env var)
logs_bucket_name = os.environ.get("LOGS_BUCKET_NAME")

LOOKER_URL = os.getenv("LOOKER_URL", "").rstrip("/")
LOOKER_OAUTH_CLIENT_GUID = os.getenv("LOOKER_OAUTH_CLIENT_GUID", "")
DATA_AGENT_ID = os.getenv("DATA_AGENT_ID", "cymbal-pets-looker-agent")

AGENT_DIR = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
# In-memory session configuration - no persistent storage
session_service_uri = None

artifact_service_uri = f"gs://{logs_bucket_name}" if logs_bucket_name else None

from fastapi.middleware.cors import CORSMiddleware

app = FastAPI()

if allow_origins:
    app.add_middleware(
        CORSMiddleware,
        allow_origins=allow_origins,
        allow_credentials=True,
        allow_methods=["*"],
        allow_headers=["*"],
    )
app.title = "acai-app"
app.description = "API for interacting with the Agent acai-app"


@app.post("/feedback")
def collect_feedback(feedback: Feedback) -> dict[str, str]:
    """Collect and log feedback.

    Args:
        feedback: The feedback data to log

    Returns:
        Success message
    """
    logger.log_struct(feedback.model_dump(), severity="INFO")
    return {"status": "success"}


class ChatRequest(BaseModel):
    message: str
    conversationId: Optional[str] = None


class ChatResponse(BaseModel):
    message: str
    conversationId: str


def parse_stream(response):
    buffer = ""
    bracket_count = 0
    in_string = False
    escape = False
    
    for chunk in response.iter_content(chunk_size=512):
        if not chunk:
            continue
        decoded = chunk.decode('utf-8')
        for char in decoded:
            buffer += char
            
            if char == '"' and not escape:
                in_string = not in_string
            
            if char == '\\' and in_string:
                escape = not escape
            else:
                escape = False
                
            if not in_string:
                if char == '{':
                    bracket_count += 1
                elif char == '}':
                    bracket_count -= 1
                    if bracket_count == 0:
                        start_idx = buffer.find('{')
                        if start_idx != -1:
                            json_str = buffer[start_idx:]
                            try:
                                yield json.loads(json_str)
                            except Exception:
                                pass
                        buffer = ""

class LookerExchangeRequest(BaseModel):
    code: str
    verifier: str
    redirect_uri: str

@app.get("/api/config")
def get_config() -> dict[str, str]:
    if not LOOKER_URL or not LOOKER_OAUTH_CLIENT_GUID:
        raise HTTPException(
            status_code=500,
            detail="Looker OAuth configuration is missing on the server.",
        )
    return {
        "looker_url": LOOKER_URL,
        "looker_client_id": LOOKER_OAUTH_CLIENT_GUID,
    }


@app.post("/api/looker_exchange")
def looker_exchange(req: LookerExchangeRequest):
    if not LOOKER_URL or not LOOKER_OAUTH_CLIENT_GUID:
        raise HTTPException(
            status_code=500,
            detail="Looker OAuth configuration is missing on the server.",
        )
    token_url = f"{LOOKER_URL}/api/token"
    payload = {
        "grant_type": "authorization_code",
        "client_id": LOOKER_OAUTH_CLIENT_GUID,
        "redirect_uri": req.redirect_uri,
        "code": req.code,
        "code_verifier": req.verifier
    }
    headers = {"Content-Type": "application/x-www-form-urlencoded"}
    
    try:
        res = requests.post(token_url, data=payload, headers=headers)
        if res.status_code != 200:
            raise HTTPException(status_code=res.status_code, detail=res.text)
        
        token_data = res.json()
        access_token = token_data.get("access_token")
        
        # Fetch user profile
        user_url = f"{LOOKER_URL}/api/4.0/user"
        user_res = requests.get(user_url, headers={"Authorization": f"Bearer {access_token}"})
        if user_res.status_code == 200:
            user_data = user_res.json()
            return {"access_token": access_token, "first_name": user_data.get("first_name")}
        
        return {"access_token": access_token, "first_name": "USER"}
    except Exception as e:
        raise HTTPException(status_code=500, detail=str(e))

@app.post("/api/chat")
def handle_chat(chat_req: ChatRequest, looker_token: str = Header(default=None, alias="Looker-Auth-Token")):
    print("handle_chat")
    def event_generator():
        print("Event generator")
        try:
            # Obtain credentials and refresh them
            credentials, project = google.auth.default(
                scopes=["https://www.googleapis.com/auth/cloud-platform"]
            )
            auth_request = google.auth.transport.requests.Request()
            credentials.refresh(auth_request)
            headers = {
                "Authorization": f"Bearer {credentials.token}",
                "Content-Type": "application/json",
                "x-server-timeout": "300"
            }
            
            agent_name = f"projects/{project}/locations/global/dataAgents/{DATA_AGENT_ID}"
            print(agent_name)
            conversation_name = chat_req.conversationId
            base_url = "https://geminidataanalytics.googleapis.com"
            
            # 1. Create a conversation if none exists
            if not conversation_name:
                create_conversation_url = f"{base_url}/v1/projects/{project}/locations/global/conversations"
                conversation_payload = {
                    "agents": [agent_name]
                }
                create_res = requests.post(create_conversation_url, headers=headers, json=conversation_payload)
                if create_res.status_code != 200:
                    yield f"data: {json.dumps({'type': 'error', 'detail': f'Failed to create conversation: {create_res.text}'})}\n\n"
                    return
                conversation_name = create_res.json().get("name")
                print(f"Conversation Name: {conversation_name}")
                if not conversation_name:
                    yield f"data: {json.dumps({'type': 'error', 'detail': 'Conversation creation response did not contain conversation name.'})}\n\n"
                    return
                yield f"data: {json.dumps({'type': 'conversation_id', 'id': conversation_name})}\n\n"
            else:
                yield f"data: {json.dumps({'type': 'conversation_id', 'id': conversation_name})}\n\n"
            
            # Use DataChatService.chat endpoint which allows passing credentials per request
            stream_url = f"{base_url}/v1/projects/{project}/locations/global:chat"
            
            payload = {
                "messages": [
                    {
                        "userMessage": {
                            "text": chat_req.message
                        }
                    }
                ],
                "conversationReference": {
                    "conversation": conversation_name,
                    "dataAgentContext": {
                        "dataAgent": agent_name
                    }
                }
            }

            if looker_token:
                payload["credentials"] = {
                    "oauth": {
                        "token": {
                            "accessToken": looker_token
                        }
                    }
                }
            
            # Send initial working state
            yield f"data: {json.dumps({'statusUpdate': {'status': {'state': 'TASK_STATE_WORKING'}}})}\n\n"
            
            try:
                print(f"Sending request to DataChatService stream: {stream_url}")
                send_res = requests.post(stream_url, headers=headers, json=payload, stream=True, timeout=300)
                if send_res.status_code != 200:
                    print(f"Response Code: 200")
                    yield f"data: {json.dumps({'type': 'error', 'detail': f'Error from agent stream: {send_res.text}'})}\n\n"
                    return
            except requests.exceptions.Timeout:
                yield f"data: {json.dumps({'type': 'error', 'detail': 'Request to DataChatService timed out after 300 seconds.'})}\n\n"
                print(f"Request to DataChatService timed out after 300 seconds.")
                return
            except Exception as e:
                yield f"data: {json.dumps({'type': 'error', 'detail': f'Request to DataChatService failed: {str(e)}'})}\n\n"
                print(f"Error from DataChatService: {str(e)}")
                return
                
            for obj in parse_stream(send_res):
                print(f"Parsed Stream Object: {json.dumps(obj, indent=2)}")
                
                # Check for v1alpha format (systemMessage)
                if "systemMessage" in obj:
                    sys_msg = obj["systemMessage"]
                    if "text" in sys_msg:
                        text_obj = sys_msg["text"]
                        
                        # Handle v1alpha format where text_obj has a "text" string
                        if "text" in text_obj:
                            text = text_obj["text"]
                            stream_event = {
                                "artifactUpdate": {
                                    "artifact": {
                                        "parts": [{"metadata": {"gda_message": {"subType": "final_response"}}, "text": text}]
                                    }
                                }
                            }
                            yield f"data: {json.dumps(stream_event)}\n\n"
                            
                        # Handle v1 format where text_obj has "parts" array and "textType"
                        elif "parts" in text_obj:
                            parts = text_obj["parts"]
                            text_type = text_obj.get("textType", "FINAL_RESPONSE")
                            sub_type = "thought" if text_type == "THOUGHT" else "final_response"
                            
                            for part in parts:
                                if isinstance(part, str):
                                    part_dict = {"text": part + "\n" if sub_type == "thought" else part}
                                else:
                                    part_dict = part.copy()
                                    if "text" in part_dict and sub_type == "thought":
                                        part_dict["text"] += "\n"
                                
                                part_dict["metadata"] = {"gda_message": {"subType": sub_type}}
                                
                                if sub_type == "thought":
                                    stream_event = {
                                        "statusUpdate": {
                                            "status": {
                                                "message": {
                                                    "content": [part_dict]
                                                }
                                            }
                                        }
                                    }
                                else:
                                    stream_event = {
                                        "artifactUpdate": {
                                            "artifact": {
                                                "parts": [part_dict]
                                            }
                                        }
                                    }
                                yield f"data: {json.dumps(stream_event)}\n\n"
                    
                    # Also support the new chart format in v1
                    if "chart" in sys_msg and "result" in sys_msg["chart"] and "vegaConfig" in sys_msg["chart"]["result"]:
                        vega_config = sys_msg["chart"]["result"]["vegaConfig"]
                        stream_event = {
                            "artifactUpdate": {
                                "artifact": {
                                    "parts": [{"data": {"vegaConfig": vega_config}}]
                                }
                            }
                        }
                        yield f"data: {json.dumps(stream_event)}\n\n"
                
                # Check for data queries and data results
                if "systemMessage" in obj:
                    sys_msg = obj["systemMessage"]
                    if "data" in sys_msg:
                        data_obj = sys_msg["data"]
                        if "dataQuery" in data_obj:
                            data_query = data_obj["dataQuery"]
                            if "sqlQuery" in data_query:
                                sql = data_query["sqlQuery"]
                                stream_event = {
                                    "artifactUpdate": {
                                        "artifact": {
                                            "parts": [{"data": {"sqlQuery": sql}}]
                                        }
                                    }
                                }
                                yield f"data: {json.dumps(stream_event)}\n\n"
                            elif "looker" in data_query:
                                looker_query = data_query["looker"]
                                stream_event = {
                                    "artifactUpdate": {
                                        "artifact": {
                                            "parts": [{"data": {"looker": looker_query}}]
                                        }
                                    }
                                }
                                yield f"data: {json.dumps(stream_event)}\n\n"
                                
                        if "result" in data_obj and "data" in data_obj["result"]:
                            result_data = data_obj["result"]["data"]
                            if isinstance(result_data, list) and len(result_data) > 0:
                                keys = list(result_data[0].keys())
                                md_table = "| " + " | ".join(keys) + " |\n"
                                md_table += "| " + " | ".join(["---"] * len(keys)) + " |\n"
                                for row in result_data:
                                    md_table += "| " + " | ".join(str(row.get(k, "")) for k in keys) + " |\n"
                                
                                stream_event = {
                                    "artifactUpdate": {
                                        "artifact": {
                                            "parts": [{"metadata": {"gda_message": {"subType": "result_data"}}, "text": "\n" + md_table + "\n"}]
                                        }
                                    }
                                }
                                yield f"data: {json.dumps(stream_event)}\n\n"
                                
                    if "error" in sys_msg:
                        error_msg = sys_msg["error"].get("message", "Unknown error")
                        stream_event = {
                            "type": "error",
                            "detail": error_msg
                        }
                        yield f"data: {json.dumps(stream_event)}\n\n"
                
        except Exception as e:
            yield f"data: {json.dumps({'type': 'error', 'detail': str(e)})}\n\n"

    return StreamingResponse(event_generator(), media_type="text/event-stream")


# Serve static files from frontend/dist if built
frontend_dist_path = os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "frontend", "dist")
if os.path.exists(frontend_dist_path):
    app.mount("/", StaticFiles(directory=frontend_dist_path, html=True), name="frontend")


# Main execution
if __name__ == "__main__":
    import uvicorn

    uvicorn.run(app, host="0.0.0.0", port=8000)
