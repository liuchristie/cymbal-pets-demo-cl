import { useState, useEffect, useRef } from 'react'
import {
  MessageSquare,
  Send,
  X,
  Loader2,
  Compass,
  RefreshCw,
  Sparkles,
  Database,
  ArrowRight
} from 'lucide-react'
import { generateCodeVerifier, generateCodeChallenge } from './utils'
import { MarkdownRenderer } from './components/MarkdownRenderer'
import { VegaEmbed } from 'react-vega'

interface Message {
  id: string
  role: 'user' | 'agent' | 'system'
  text: string
  timestamp: Date
}

const extractSQLQuery = (thoughts: string): string => {
  if (!thoughts) return "";

  // 1. Try to find code block first: ```sql ... ```
  const codeBlockMatch = thoughts.match(/```sql([\s\S]*?)```/i);
  if (codeBlockMatch) {
    return codeBlockMatch[1].trim();
  }

  // 2. Try to find "Executing: SELECT ... " or similar query executions
  const executingMatch = thoughts.match(/Executing:\s*([\s\S]*?)(?:$|\n\n|\n[a-zA-Z])/i);
  if (executingMatch) {
    const candidate = executingMatch[1].trim();
    if (candidate.toUpperCase().includes("SELECT") || candidate.toUpperCase().includes("FROM")) {
      return candidate;
    }
  }

  // 3. Fallback: search for SELECT ... FROM
  const selectIndex = thoughts.toUpperCase().indexOf("SELECT");
  if (selectIndex !== -1) {
    const selectText = thoughts.substring(selectIndex);
    const endMatch = selectText.match(/([\s\S]*?)(?:\n\n|\n[A-Z][a-z]+:)/);
    if (endMatch) {
      return endMatch[1].trim();
    }
    return selectText.trim();
  }

  return "";
};

function App() {
  const [isChatOpen, setIsChatOpen] = useState(true)
  const [messages, setMessages] = useState<Message[]>([
    {
      id: 'welcome',
      role: 'agent',
      text: "Welcome to Cymbal Pets Lakehouse Assistant. Ask me anything about store sales, orders, or database metrics. For example: 'What is the total sales for the last 3 months?'",
      timestamp: new Date()
    }
  ])
  const [input, setInput] = useState('')
  const [isLoading, setIsLoading] = useState(false)
  const [conversationId, setConversationId] = useState<string | null>(null)
  const [activeTab, setActiveTab] = useState<'home' | 'dashboards' | 'help'>('home')
  const [firstName, setFirstName] = useState<string>('LOGIN')

  const [lookerConfig, setLookerConfig] = useState<{ lookerUrl: string; clientId: string } | null>(() => {
    const envUrl = import.meta.env.VITE_LOOKER_URL?.replace(/\/+$/, '')
    const envClientId = import.meta.env.VITE_LOOKER_CLIENT_ID
    return envUrl && envClientId ? { lookerUrl: envUrl, clientId: envClientId } : null
  })
  const REDIRECT_URI = window.location.origin

  const loadLookerConfig = async () => {
    if (lookerConfig) return lookerConfig
    const res = await fetch('/api/config')
    if (!res.ok) {
      throw new Error('Failed to load Looker OAuth configuration from server')
    }
    const data = await res.json()
    const config = {
      lookerUrl: String(data.looker_url || '').replace(/\/+$/, ''),
      clientId: String(data.looker_client_id || '')
    }
    if (!config.lookerUrl.startsWith('https://') || !config.clientId) {
      throw new Error('Invalid Looker OAuth configuration')
    }
    setLookerConfig(config)
    return config
  }

  const login = async () => {
    try {
      const { lookerUrl, clientId } = await loadLookerConfig()
      const codeVerifier = generateCodeVerifier();
      localStorage.setItem('looker_verifier', codeVerifier);
      const codeChallenge = await generateCodeChallenge(codeVerifier);
      const url = `${lookerUrl}/auth?response_type=code&client_id=${encodeURIComponent(clientId)}&redirect_uri=${encodeURIComponent(REDIRECT_URI)}&code_challenge=${codeChallenge}&code_challenge_method=S256&scope=cors_api`;
      window.location.href = url;
    } catch (e: any) {
      console.error('Login Error:', e);
      setMessages(prev => [
        ...prev,
        {
          id: Math.random().toString(36).substring(7),
          role: 'system',
          text: `Login error: ${e.message || 'Unable to start Looker login.'}`,
          timestamp: new Date()
        }
      ])
    }
  }

  useEffect(() => {
    const handleOAuth = async () => {
      const urlParams = new URLSearchParams(window.location.search);
      const code = urlParams.get('code');
      if (code) {
        const verifier = localStorage.getItem('looker_verifier');
        if (verifier) {
          try {
            const res = await fetch(`/api/looker_exchange`, {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({
                code: code,
                verifier: verifier,
                redirect_uri: REDIRECT_URI
              })
            });
            const data = await res.json();
            if (data.access_token) {
              localStorage.setItem('looker_token', data.access_token);
              if (data.first_name) {
                const name = data.first_name.toUpperCase();
                setFirstName(name);
                localStorage.setItem('looker_first_name', name);
              }
            }
          } catch (e) {
            console.error('OAuth Error', e);
          }
        }
        window.history.replaceState({}, document.title, window.location.pathname);
      } else {
        // If we already have a token and the page just loaded without code, we could optionally verify it here,
        // but since we get first_name from the exchange, we can skip fetching user on every load, 
        // or just keep it simple. If we want to restore first name on refresh without login, we would need to store first_name in localStorage.
        const storedName = localStorage.getItem('looker_first_name');
        if (storedName) {
          setFirstName(storedName);
        }
      }
    };
    handleOAuth();
  }, [])

  const logout = () => {
    localStorage.removeItem('looker_token');
    localStorage.removeItem('looker_first_name');
    localStorage.removeItem('looker_verifier');
    setFirstName('LOGIN');
  };

  const messagesEndRef = useRef<HTMLDivElement>(null)

  // Load conversation ID from localStorage on mount
  useEffect(() => {
    const savedId = localStorage.getItem('acai_conversation_id')
    if (savedId) {
      setConversationId(savedId)
      // Retrieve history or just keep it
    }
  }, [])

  // Auto-scroll to bottom of messages
  useEffect(() => {
    messagesEndRef.current?.scrollIntoView({ behavior: 'smooth' })
  }, [messages])

  const handleSendMessage = async (textToSend: string) => {
    if (!textToSend.trim() || isLoading) return

    const userMsg: Message = {
      id: Math.random().toString(36).substring(7),
      role: 'user',
      text: textToSend,
      timestamp: new Date()
    }

    setMessages(prev => [...prev, userMsg])
    setInput('')
    setIsLoading(true)

    let currentThoughtText = ""
    let currentFinalText = ""
    let currentTableText = ""
    let currentDataQuery = ""
    let currentImages: string[] = []
    let currentVegaConfig: any = null

    try {
      const token = localStorage.getItem('looker_token');
      if (!token) {
        login();
        setIsLoading(false);
        return;
      }

      const response = await fetch('/api/chat', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Looker-Auth-Token': token || ''
        },
        body: JSON.stringify({
          message: textToSend,
          conversationId: conversationId || undefined
        })
      })

      if (!response.ok) {
        throw new Error(await response.text())
      }

      const reader = response.body?.getReader()
      if (!reader) throw new Error("No response reader")

      const decoder = new TextDecoder()
      let buffer = ""
      const agentMsgId = Math.random().toString(36).substring(7)

      setMessages(prev => [
        ...prev,
        {
          id: agentMsgId,
          role: 'agent',
          text: "Thinking...",
          timestamp: new Date(),
          thoughts: "",
          table: ""
        } as any
      ])

      while (true) {
        const { value, done } = await reader.read()
        if (done) break

        buffer += decoder.decode(value, { stream: true })
        const lines = buffer.split('\n')
        buffer = lines.pop() || ""

        for (const line of lines) {
          const cleanedLine = line.trim()
          if (!cleanedLine.startsWith("data:")) continue

          const rawData = cleanedLine.slice(5).trim()
          try {
            const dataObj = JSON.parse(rawData)

            if (dataObj.type === 'conversation_id') {
              setConversationId(dataObj.id)
              localStorage.setItem('acai_conversation_id', dataObj.id)
            } else if (dataObj.type === 'error') {
              throw new Error(dataObj.detail)
            } else {
              if (dataObj.statusUpdate) {
                const statusUpdate = dataObj.statusUpdate
                const content = statusUpdate.status?.message?.content || []
                for (const part of content) {
                  const subType = part.metadata?.gda_message?.subType
                  const partText = part.text || ""

                  if (subType === 'thought') {
                    currentThoughtText += partText + "\n"
                  } else if (statusUpdate.status?.state === 'TASK_STATE_FAILED') {
                    currentFinalText += partText + "\n"
                  }

                  if (part.data) {
                    const dataObj = part.data.data || part.data;
                    if (dataObj.vegaConfig) {
                      currentVegaConfig = dataObj.vegaConfig;
                    } else if (dataObj.sqlQuery) {
                      currentDataQuery += "```sql\n" + dataObj.sqlQuery + "\n```\n";
                    } else if (dataObj.looker) {
                      currentDataQuery += "```json\n" + JSON.stringify(dataObj.looker, null, 2) + "\n```\n";
                    } else {
                      currentDataQuery += (typeof dataObj === 'string' ? dataObj : JSON.stringify(dataObj, null, 2)) + "\n";
                    }
                  }

                  if (part.inlineData && part.inlineData.mimeType?.startsWith('image/')) {
                    const imgUrl = `data:${part.inlineData.mimeType};base64,${part.inlineData.data}`
                    if (!currentImages.includes(imgUrl)) {
                      currentImages.push(imgUrl)
                    }
                  }
                }
              } else if (dataObj.artifactUpdate) {
                const artifactUpdate = dataObj.artifactUpdate
                const parts = artifactUpdate.artifact?.parts || []
                for (const part of parts) {
                  const subType = part.metadata?.gda_message?.subType
                  const partText = part.text || ""

                  if (subType === 'result_data') {
                    currentTableText += partText
                  } else if (subType === 'final_response') {
                    currentFinalText += partText
                  }

                  if (part.data) {
                    const dataObj = part.data.data || part.data;
                    if (dataObj.vegaConfig) {
                      currentVegaConfig = dataObj.vegaConfig;
                    } else if (dataObj.sqlQuery) {
                      currentDataQuery += "```sql\n" + dataObj.sqlQuery + "\n```\n";
                    } else if (dataObj.looker) {
                      currentDataQuery += "```json\n" + JSON.stringify(dataObj.looker, null, 2) + "\n```\n";
                    } else {
                      currentDataQuery += (typeof dataObj === 'string' ? dataObj : JSON.stringify(dataObj, null, 2)) + "\n";
                    }
                  }

                  if (part.inlineData && part.inlineData.mimeType?.startsWith('image/')) {
                    const imgUrl = `data:${part.inlineData.mimeType};base64,${part.inlineData.data}`
                    if (!currentImages.includes(imgUrl)) {
                      currentImages.push(imgUrl)
                    }
                  }
                }
              }

              setMessages(prev => prev.map(m => {
                if (m.id === agentMsgId) {
                  let displayedText = ""
                  if (currentFinalText) {
                    displayedText = currentFinalText
                  } else if (currentTableText) {
                    displayedText = currentTableText
                  } else if (currentThoughtText) {
                    displayedText = currentThoughtText.split('\n').filter(Boolean).pop() || "Thinking..."
                  }

                  return {
                    ...m,
                    text: displayedText,
                    thoughts: currentThoughtText,
                    table: currentTableText,
                    sql: currentDataQuery.trim() || extractSQLQuery(currentThoughtText),
                    images: [...currentImages],
                    vegaConfig: currentVegaConfig
                  } as any
                }
                return m
              }))
            }
          } catch (e: any) {
            // Re-throw if it's our own error, otherwise ignore JSON parse error
            if (!(e instanceof SyntaxError)) {
              throw e;
            }
          }
        }
      }

    } catch (error: any) {
      console.error('Error calling chat API:', error)
      const errorMsg: Message = {
        id: Math.random().toString(36).substring(7),
        role: 'system',
        text: `Error: ${error.message || 'Could not connect to assistant backend.'}`,
        timestamp: new Date()
      }
      setMessages(prev => [...prev, errorMsg])
    } finally {
      setIsLoading(false)
    }
  }

  const handleClearConversation = () => {
    setConversationId(null)
    localStorage.removeItem('acai_conversation_id')
    setMessages([
      {
        id: 'welcome-new',
        role: 'agent',
        text: "Conversation reset. How can I help you analyze the lakehouse data today?",
        timestamp: new Date()
      }
    ])
  }

  const suggestionChips = [
    "Total purchase orders by distribution center with bar chart",
    "Total count of customers by city",
    "Calculate the cumulative sum of quantities for each product over time."
  ]

  return (
    <div className="relative w-screen h-screen flex overflow-hidden font-sans bg-black text-white">
      {/* Background Hero Banner Section */}
      <div
        className={`relative h-full flex-1 transition-all duration-300 ease-in-out ${isChatOpen ? 'w-2/3' : 'w-full'
          }`}
      >
        {/* Banner image with black gradient overlay */}
        <div className="absolute inset-0 w-full h-full bg-cover bg-center select-none" style={{ backgroundImage: "url('/pets1.jpg')" }}>
          <div className="absolute inset-0 bg-gradient-to-r from-black via-black/50 to-black" />
          <div className="absolute inset-0 bg-gradient-to-t from-black via-transparent to-black/30" />
        </div>

        {/* Top Header Navigation */}
        <header className="absolute top-0 left-0 right-0 z-10 flex items-center justify-between px-8 py-6 bg-transparent">
          {/* Logo - always black background */}
          <div className="bg-black p-2 rounded-lg flex items-center justify-center">
            <img src="/logo.jpeg" alt="Acai Logo" className="h-10 w-auto object-contain" />
          </div>

          {/* Navigation Links */}
          <nav className="hidden md:flex items-center space-x-12">
            <button
              onClick={() => setActiveTab('home')}
              className={`text-sm tracking-wider uppercase font-medium transition-colors hover:text-mint ${activeTab === 'home' ? 'text-mint' : 'text-mint-light'
                }`}
            >
              Home
            </button>
            <button
              onClick={() => setActiveTab('dashboards')}
              className={`text-sm tracking-wider uppercase font-medium transition-colors hover:text-mint ${activeTab === 'dashboards' ? 'text-mint' : 'text-mint-light'
                }`}
            >
              Dashboards
            </button>
            <button
              onClick={() => setActiveTab('help')}
              className={`text-sm tracking-wider uppercase font-medium transition-colors hover:text-mint ${activeTab === 'help' ? 'text-mint' : 'text-mint-light'
                }`}
            >
              Help
            </button>
          </nav>

          {/* Right Login / Chat Toggle */}
          <div className="flex items-center space-x-6">
            <button onClick={() => firstName === 'LOGIN' ? login() : logout()} className="text-xs tracking-widest uppercase font-semibold text-white px-5 py-2 bg-white/10 rounded-full hover:bg-white/20 transition-all cursor-pointer z-50">
              {firstName === 'LOGIN' ? 'LOGIN' : `LOGOUT (${firstName})`}
            </button>
            {!isChatOpen && (
              <button
                onClick={() => setIsChatOpen(true)}
                className="bg-mint text-black p-3 rounded-full hover:scale-105 transition-all flex items-center gap-2"
              >
                <MessageSquare className="h-5 w-5" />
                <span className="text-xs uppercase tracking-wider font-bold hidden sm:inline">DATA CHAT</span>
              </button>
            )}
          </div>
        </header>

        {/* Hero Central Content */}
        <div className="absolute inset-0 flex flex-col justify-center px-12 md:px-20 max-w-2xl select-none">
          <div className="inline-flex items-center gap-2 bg-mint/10 text-mint px-4 py-1.5 rounded-full text-xs uppercase tracking-widest font-semibold w-max mb-6">
            <Sparkles className="h-3.5 w-3.5" />
            Conversational Analytics
          </div>
          <h1 className="text-5xl md:text-7xl font-bold tracking-tight mb-6 leading-tight">
            Cymbal Pets <br />
            <span className="text-mint bg-gradient-to-r from-mint to-mint-light bg-clip-text text-transparent">Insights</span>
          </h1>
          <p className="text-lg text-mint-light/80 mb-8 leading-relaxed font-light">
            Query real-time sales metrics, customer profiles, and location inventory using natural language with our Conversational Agent.
          </p>
          <div className="flex flex-wrap gap-4">
            <a
              href="#explore"
              onClick={() => setIsChatOpen(true)}
              className="inline-flex items-center gap-2 bg-mint text-black font-bold text-xs uppercase tracking-widest px-8 py-4 rounded-full hover:scale-105 hover:bg-mint/90 transition-all"
            >
              Start Analyzing <ArrowRight className="h-4 w-4" />
            </a>
            <button
              onClick={() => setActiveTab('dashboards')}
              className="inline-flex items-center gap-2 bg-white/10 text-white font-bold text-xs uppercase tracking-widest px-8 py-4 rounded-full hover:bg-white/20 transition-all"
            >
              View Dashboards
            </button>
          </div>
        </div>

        {/* Footer Details */}
        <div className="absolute bottom-6 left-12 right-12 flex items-center justify-between text-xs text-mint-light/40 select-none">
          <div>© {new Date().getFullYear()} CYMBAL CO. ALL RIGHTS RESERVED.</div>
          <div className="flex gap-6">
            <a href="#privacy" className="hover:text-mint transition-colors">PRIVACY POLICY</a>
            <a href="#terms" className="hover:text-mint transition-colors">TERMS OF USE</a>
          </div>
        </div>
      </div>

      {/* Slide-out Chat Panel (takes 1/2 viewport width) */}
      <aside
        className={`h-full bg-neutral-950 flex flex-col transition-all duration-300 ease-in-out ${isChatOpen ? 'w-full md:w-1/2 min-w-[400px]' : 'w-0 overflow-hidden min-w-0'
          }`}
      >
        {/* Chat Panel Header */}
        <div className="p-6 bg-neutral-900 flex items-center justify-between">
          <div className="flex items-center gap-3">
            <div className="bg-mint/10 p-2 rounded-lg text-mint">
              <Database className="h-5 w-5" />
            </div>
            <div>
              <h2 className="text-xs uppercase tracking-widest font-bold text-white">Cymbal Pets</h2>
              <p className="text-[10px] uppercase tracking-wider text-mint font-semibold">Gemini Data Analytics Agent</p>
            </div>
          </div>

          <div className="flex items-center gap-3">
            {conversationId && (
              <button
                onClick={handleClearConversation}
                title="Reset conversation"
                className="p-2 text-neutral-400 hover:text-white hover:bg-neutral-800 rounded-full transition-all"
              >
                <RefreshCw className="h-4 w-4" />
              </button>
            )}
            <button
              onClick={() => setIsChatOpen(false)}
              className="p-2 text-neutral-400 hover:text-white hover:bg-neutral-800 rounded-full transition-all"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        </div>

        {/* Chat Message List */}
        <div className="flex-1 overflow-y-auto p-6 space-y-6">
          {messages.map((msg) => (
            <div
              key={msg.id}
              className={`flex flex-col ${msg.role === 'user' ? 'items-end' : 'items-start'
                }`}
            >
              <span className="text-[9px] uppercase tracking-wider text-neutral-500 mb-1.5 px-1 font-medium">
                {msg.role === 'user' ? 'You' : msg.role === 'agent' ? 'Assistant' : 'System'}
              </span>
              <div
                className={`max-w-[85%] rounded-2xl px-4 py-3 text-sm leading-relaxed ${msg.role === 'user'
                  ? 'bg-mint text-black font-medium'
                  : msg.role === 'system'
                    ? 'bg-red-950/40 text-red-300'
                    : 'bg-neutral-900 text-neutral-200'
                  }`}
              >
                {/* Collapsible Thoughts process */}
                {(msg as any).thoughts && (
                  <details className="mb-3 text-xs text-neutral-400 bg-neutral-950/50 p-2.5 rounded-xl border-none outline-none">
                    <summary className="cursor-pointer font-bold uppercase tracking-wider text-[9px] text-mint select-none">
                      Show reasoning & logs
                    </summary>
                    <div className="mt-2 whitespace-pre-line font-mono text-[10px] leading-relaxed max-h-48 overflow-y-auto">
                      {(msg as any).thoughts}
                    </div>
                  </details>
                )}

                {/* Collapsible SQL Query */}
                {(msg as any).sql && (
                  <details className="mb-3 text-xs text-neutral-400 bg-neutral-950/50 p-2.5 rounded-xl border-none outline-none">
                    <summary className="cursor-pointer font-bold uppercase tracking-wider text-[9px] text-mint flex items-center gap-1.5 select-none">
                      <Database className="h-3.5 w-3.5 text-mint" />
                      View Looker Query
                    </summary>
                    <pre className="mt-2 p-2.5 bg-black/40 rounded-lg font-mono text-[10px] text-neutral-300 overflow-x-auto whitespace-pre-wrap leading-normal select-all">
                      {(msg as any).sql}
                    </pre>
                  </details>
                )}

                {/* Main text response */}
                {msg.role === 'agent' ? (
                  <MarkdownRenderer text={msg.text} />
                ) : (
                  <p className="whitespace-pre-line">{msg.text}</p>
                )}

                {/* Markdown Table result data */}
                {(msg as any).table && (
                  <div className="mt-2.5">
                    <MarkdownRenderer text={(msg as any).table} />
                  </div>
                )}

                {/* Vega Chart */}
                {(msg as any).vegaConfig && (
                  <div className="mt-3 bg-white text-black rounded-xl p-4 overflow-x-auto w-full max-w-full">
                    <VegaEmbed spec={(msg as any).vegaConfig} options={{ actions: false }} />
                  </div>
                )}

                {/* Generated Images */}
                {(msg as any).images && (msg as any).images.length > 0 && (
                  <div className="mt-3 grid grid-cols-1 gap-2 select-none">
                    {(msg as any).images.map((imgUrl: string, idx: number) => (
                      <img
                        key={idx}
                        src={imgUrl}
                        alt="Generated analytics chart"
                        className="rounded-xl max-h-64 object-contain bg-neutral-950/40 w-full"
                      />
                    ))}
                  </div>
                )}
              </div>
            </div>
          ))}

          {isLoading && (
            <div className="flex flex-col items-start">
              <span className="text-[9px] uppercase tracking-wider text-neutral-500 mb-1.5 px-1 font-medium">
                Assistant
              </span>
              <div className="bg-neutral-900 text-neutral-400 rounded-2xl px-4 py-3 flex items-center gap-2 text-sm">
                <Loader2 className="h-4 w-4 animate-spin text-mint" />
                Processing lakehouse query...
              </div>
            </div>
          )}
          <div ref={messagesEndRef} />
        </div>

        {/* Sugggestions list */}
        {!isLoading && (
          <div className="px-6 py-2 space-y-2 select-none">
            <span className="text-[9px] uppercase tracking-widest text-neutral-500 font-semibold block mb-1">
              SUGGESTED QUERIES
            </span>
            <div className="flex flex-col gap-2">
              {suggestionChips.map((chip, index) => (
                <button
                  key={index}
                  onClick={() => handleSendMessage(chip)}
                  className="text-left text-xs text-mint-light/70 bg-neutral-900/50 hover:bg-neutral-900 hover:text-mint px-4 py-2.5 rounded-xl transition-all flex items-center gap-2"
                >
                  <Compass className="h-3.5 w-3.5 text-mint/60" />
                  {chip}
                </button>
              ))}
            </div>
          </div>
        )}

        {/* Input Bar */}
        <div className="p-6 bg-neutral-900/60">
          <form
            onSubmit={(e) => {
              e.preventDefault()
              handleSendMessage(input)
            }}
            className="flex items-center gap-2 bg-neutral-950 p-2.5 rounded-full"
          >
            <input
              type="text"
              value={input}
              onChange={(e) => setInput(e.target.value)}
              placeholder="Ask about sales, orders, tables..."
              disabled={isLoading}
              className="flex-1 bg-transparent px-4 py-1 text-sm outline-none text-white placeholder-neutral-500 disabled:opacity-50"
            />
            <button
              type="submit"
              disabled={!input.trim() || isLoading}
              className="bg-mint text-black p-2.5 rounded-full hover:scale-105 transition-all disabled:opacity-40 disabled:scale-100 flex items-center justify-center"
            >
              <Send className="h-4 w-4" />
            </button>
          </form>
        </div>
      </aside>
    </div>
  )
}

export default App
