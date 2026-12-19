import React, { useState, useEffect, useRef } from 'react';
import { motion } from 'framer-motion';
import {
  Compass,
  User,
  Send,
  Mic,
  MicOff,
  X,
  RotateCcw,
  TrendingUp,
  ArrowRight,
  Maximize2,
  Minimize2,
  Activity,
  CalendarClock,
  Smartphone,
  Clock,
  AlertTriangle,
  BarChart2,
  Target,
  Lightbulb,
  Receipt,
  ShieldCheck,
} from 'lucide-react';
import { aiApi } from '../../api/endpoints/ai';
import { useUIStore } from '../../store/useUIStore';
import { useAuthStore } from '../../store/useAuthStore';
import RecoveryPlanner from '../cashflow/RecoveryPlanner';
import {
  CartesianGrid,
  Legend,
  Line,
  LineChart,
  ReferenceLine,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';

const INITIAL_SUGGESTIONS = [
  { text: 'What is my financial health score?', icon: Activity },
  { text: 'What if no income arrives in the next 30 days?', icon: CalendarClock },
  { text: 'Can I buy a ₹12,000 phone today?', icon: Smartphone },
  { text: 'What if my salary is delayed by 10 days?', icon: Clock },
  { text: 'What if I have an unexpected ₹5,000 expense today?', icon: AlertTriangle },
  { text: 'How much did I spend this month vs last month?', icon: BarChart2 },
  { text: 'Am I on track with my monthly budget?', icon: Target },
  { text: 'Give me 3 tips to save ₹3,000 on my top category.', icon: Lightbulb },
  { text: 'What were my highest 3 expenses recently?', icon: Receipt },
];

const formatMoney = (value) =>
  new Intl.NumberFormat('en-IN', {
    style: 'currency',
    currency: 'INR',
    maximumFractionDigits: 2,
  }).format(Number(value));

function DecisionChatChart({ simulation }) {
  const timeline = (simulation.timeline || []).map((point) => ({
    ...point,
    baseline: Number(point.baseline),
    simulated: Number(point.simulated),
    recovery: Number(point.recovery),
  }));

  return (
    <div className="mt-3 space-y-2 border-t border-[#DDD6C7] dark:border-[#242B36] pt-3">
      <p className="text-xs font-semibold text-[#14191F] dark:text-[#F3F0EA]">
        30-day cash-flow comparison
      </p>
      <div className="h-44 w-full min-w-0">
        <ResponsiveContainer width="100%" height="100%">
          <LineChart data={timeline} margin={{ right: 8, top: 6, bottom: 0, left: 0 }}>
            <CartesianGrid strokeDasharray="3 3" strokeOpacity={0.2} />
            <XAxis dataKey="label" minTickGap={25} tick={{ fontSize: 10, fill: '#8C8476' }} />
            <YAxis tickFormatter={(v) => `${v / 1000}k`} width={35} tick={{ fontSize: 10, fill: '#8C8476' }} />
            <Tooltip formatter={formatMoney} />
            <Legend />
            <ReferenceLine y={Number(simulation.buffer)} stroke="#D96B27" strokeDasharray="4 4" />
            <Line name="Original" dataKey="baseline" stroke="#15803D" dot={false} strokeWidth={2} />
            <Line name="Scenario" dataKey="simulated" stroke="#D9383A" dot={false} strokeWidth={2} />
            {Number(simulation.applied_daily_saving) > 0 && (
              <Line name="With spending cut" dataKey="recovery" stroke="#D96B27" dot={false} strokeWidth={2} />
            )}
          </LineChart>
        </ResponsiveContainer>
      </div>
    </div>
  );
}

function InsightStrip({ metrics, simulation }) {
  if (!metrics && !simulation) return null;

  const headlineNum = simulation
    ? formatMoney(simulation.scenario_lowest ?? 0)
    : metrics?.total_spent_current_month != null
    ? formatMoney(metrics.total_spent_current_month)
    : null;

  const headlineLabel = simulation
    ? 'Scenario Lowest Balance'
    : 'Month Outflow Grounded';

  const verdict = simulation
    ? Number(simulation.buffer_gap || 0) > 0
      ? `Dips ${formatMoney(simulation.buffer_gap)} below your safety buffer.`
      : 'Stays above your cash safety buffer.'
    : 'Calculated from your ledger for this response.';

  if (!headlineNum) return null;

  return (
    <div className="mb-2.5 p-3 rounded-xl bg-[#F6F3EC] dark:bg-[#0E1116] border border-[#DDD6C7] dark:border-[#242B36] flex items-center justify-between gap-3">
      <div className="min-w-0">
        <span className="text-[10px] font-bold uppercase tracking-wider text-[#8C8476] block">
          {headlineLabel}
        </span>
        <p className="text-base font-bold text-[#14191F] dark:text-[#F3F0EA] money-num">
          {headlineNum}
        </p>
        <p className="text-[11px] text-[#524C42] dark:text-[#A0998C] truncate">{verdict}</p>
      </div>
      <ShieldCheck className="w-5 h-5 text-[#15803D] dark:text-[#34D399] shrink-0" />
    </div>
  );
}

export const AIChatAdvisorModal = () => {
  const { isGlobalAIChatOpen, closeGlobalAIChat } = useUIStore();
  const [messages, setMessages] = useState([
    {
      role: 'assistant',
      content:
        "**Ready when you are.** I read your live balances, upcoming bills, and spending velocity to answer cash-flow questions and stress-test decisions.",
      suggested_actions: INITIAL_SUGGESTIONS,
    },
  ]);
  const [input, setInput] = useState('');
  const [loading, setLoading] = useState(false);
  const [isRecording, setIsRecording] = useState(false);
  const [isExpanded, setIsExpanded] = useState(false);
  const userId = useAuthStore(state => state.user?.id);
  const [historyLoading, setHistoryLoading] = useState(false);
  const [historyError, setHistoryError] = useState('');
  const messagesEndRef = useRef(null);
  const recognitionRef = useRef(null);
  const pendingUserRef = useRef(null);

  useEffect(() => {
    setMessages([]);
    setInput('');
    setHistoryError('');
    setLoading(false);
  }, [userId]);

  useEffect(() => {
    if (!isGlobalAIChatOpen || !userId || pendingUserRef.current === userId) return;
    let active = true;
    setHistoryLoading(true);
    setHistoryError('');
    aiApi.getChatHistory().then(res => {
      if (!active) return;
      const turns = res?.data || [];
      setMessages(turns.length ? turns.flatMap(turn => [
        { role: 'user', content: turn.question },
        { role: 'assistant', content: turn.response.reply,
          suggested_actions: turn.response.suggested_actions,
          metrics: turn.response.referenced_metrics,
          simulation: turn.response.decision_simulation,
          sources: turn.response.sources, generationMode: turn.response.generation_mode },
      ]) : [{ role: 'assistant', content: 'Ask about your spending, goals or cash flow. I can retrieve relevant records and recall your saved conversations.', suggested_actions: INITIAL_SUGGESTIONS }]);
    }).catch(err => {
      if (active) setHistoryError(err?.message || 'Unable to load saved conversation. Please reopen the advisor to retry.');
    }).finally(() => { if (active) setHistoryLoading(false); });
    return () => { active = false; };
  }, [isGlobalAIChatOpen, userId]);

  useEffect(() => {
    if (typeof window !== 'undefined') {
      const SpeechRecognition = window.SpeechRecognition || window.webkitSpeechRecognition;
      if (SpeechRecognition) {
        const recognition = new SpeechRecognition();
        recognition.continuous = false;
        recognition.interimResults = false;
        recognition.lang = 'en-IN';

        recognition.onresult = (event) => {
          const transcript = event.results[0][0].transcript;
          if (transcript) setInput(transcript);
          setIsRecording(false);
        };
        recognition.onerror = () => setIsRecording(false);
        recognition.onend = () => setIsRecording(false);

        recognitionRef.current = recognition;
      }
    }
  }, []);

  const toggleRecording = () => {
    if (!recognitionRef.current) return;
    if (isRecording) {
      recognitionRef.current.stop();
      setIsRecording(false);
    } else {
      try {
        recognitionRef.current.start();
        setIsRecording(true);
      } catch {
        setIsRecording(false);
      }
    }
  };

  useEffect(() => {
    if (isGlobalAIChatOpen) {
      messagesEndRef.current?.scrollIntoView({ behavior: 'smooth' });
    }
  }, [messages, isGlobalAIChatOpen, loading]);

  const handleSendMessage = async (textToSend = null) => {
    const messageContent = (textToSend || input).trim();
    if (!messageContent || loading || historyLoading || historyError) return;
    const requestUserId = userId;
    pendingUserRef.current = requestUserId;

    const userMessage = { role: 'user', content: messageContent };
    const newMessages = [...messages, userMessage];
    setMessages(newMessages);
    setInput('');
    setLoading(true);

    try {
      // Build lightweight conversation history for backend context
      const historyPayload = messages
        .slice(-8)
        .map((m) => ({ role: m.role, content: m.content }));

      const res = await aiApi.chat({
        message: messageContent,
        history: historyPayload,
      });

      const aiResponse = res?.data || res;
      if (useAuthStore.getState().user?.id !== requestUserId) return;
      if (aiResponse && aiResponse.reply) {
        setMessages((prev) => [
          ...prev,
          {
            role: 'assistant',
            content: aiResponse.reply,
            suggested_actions: aiResponse.suggested_actions || [],
            metrics: aiResponse.referenced_metrics,
            simulation: aiResponse.decision_simulation,
            sources: aiResponse.sources,
            generationMode: aiResponse.generation_mode,
          },
        ]);
      } else {
        throw new Error('No response from copilot.');
      }
    } catch (err) {
      if (useAuthStore.getState().user?.id !== requestUserId) return;
      const errMsg =
        err?.response?.data?.detail ||
        err?.message ||
        'Unable to connect to Financial Copilot. Please check your configuration.';
      setMessages((prev) => [
        ...prev,
        {
          role: 'assistant',
          content: `**Connection issue:** ${errMsg}`,
          isError: true,
        },
      ]);
    } finally {
      if (pendingUserRef.current === requestUserId) pendingUserRef.current = null;
      if (useAuthStore.getState().user?.id === requestUserId) setLoading(false);
    }
  };

  const handleResetChat = async () => {
    if (loading || historyLoading || !window.confirm('Clear your saved advisor conversation and memory? Financial records will remain available.')) return;
    setHistoryLoading(true);
    const requestUserId = userId;
    try {
      await aiApi.clearChatHistory();
      if (useAuthStore.getState().user?.id !== requestUserId) return;
      setHistoryError('');
      setMessages([
        {
          role: 'assistant',
          content:
            'Saved conversation memory cleared. Ask me about your current financial records or start a new conversation.',
          suggested_actions: INITIAL_SUGGESTIONS,
        },
      ]);
    } catch (err) {
      if (useAuthStore.getState().user?.id === requestUserId) setHistoryError(err?.message || 'Unable to clear saved conversation. Please try again.');
    } finally {
      if (useAuthStore.getState().user?.id === requestUserId) setHistoryLoading(false);
    }
  };

  if (!isGlobalAIChatOpen) return null;

  const renderFormattedContent = (content) => {
    return content.split('\n').map((line, idx) => {
      let trimmed = line.trim();
      if (!trimmed) return <div key={idx} className="h-2" />;

      if (trimmed.startsWith('### ')) {
        return (
          <h4 key={idx} className="font-bold text-[#14191F] dark:text-[#F3F0EA] text-sm mt-2 mb-1">
            {trimmed.replace('### ', '')}
          </h4>
        );
      }
      if (trimmed.startsWith('## ')) {
        return (
          <h3 key={idx} className="font-bold text-[#14191F] dark:text-[#F3F0EA] text-base mt-2 mb-1">
            {trimmed.replace('## ', '')}
          </h3>
        );
      }

      const isBullet = trimmed.startsWith('- ') || trimmed.startsWith('* ');
      if (isBullet) trimmed = trimmed.substring(2);

      const parts = trimmed.split(/(\*\*.*?\*\*)/g);
      const formattedParts = parts.map((part, pIdx) => {
        if (part.startsWith('**') && part.endsWith('**')) {
          return (
            <strong key={pIdx} className="font-semibold text-[#D96B27] dark:text-[#FA7F35]">
              {part.slice(2, -2)}
            </strong>
          );
        }
        return part;
      });

      if (isBullet) {
        return (
          <div key={idx} className="flex items-start gap-2 my-0.5 text-xs sm:text-sm text-[#524C42] dark:text-[#DDD5C4]">
            <span className="text-[#D96B27] font-bold">•</span>
            <span>{formattedParts}</span>
          </div>
        );
      }

      return (
        <p key={idx} className="text-xs sm:text-sm text-[#14191F] dark:text-[#F3F0EA] my-0.5 leading-relaxed">
          {formattedParts}
        </p>
      );
    });
  };

  return (
    <div className="fixed inset-0 z-50 flex items-end sm:items-center justify-center sm:justify-end p-0 sm:p-4 bg-[#0E1116]/50 backdrop-blur-xs">
      <div
        className={`w-full bg-[#FFFDF9] dark:bg-[#151A22] border border-[#DDD6C7] dark:border-[#242B36] rounded-t-3xl sm:rounded-3xl flex flex-col transition-all duration-200 overflow-hidden ${
          isExpanded ? 'sm:w-[700px] h-[90vh] sm:h-[85vh]' : 'sm:w-[460px] h-[85vh] sm:h-[640px]'
        }`}
      >
        {/* Copilot Panel Header */}
        <div className="flex items-center justify-between px-5 py-4 bg-[#14191F] dark:bg-[#0E1116] text-[#F3F0EA] border-b border-[#242B36]">
          <div className="flex items-center gap-3">
            <div className="w-9 h-9 rounded-xl bg-[#D96B27] text-white flex items-center justify-center">
              <Compass className="w-5 h-5" />
            </div>
            <div>
              <div className="flex items-center gap-2">
                <h3 className="font-bold text-sm sm:text-base font-editorial text-[#FFFDF9]">
                  FinTrack Copilot
                </h3>
                <span className="px-2 py-0.5 rounded-full text-[10px] uppercase tracking-wider font-semibold bg-[#15803D]/25 text-[#34D399] border border-[#34D399]/30">
                  RAG Memory
                </span>
              </div>
              <p className="text-[11px] text-[#A0998C]">Cash-flow telemetry &amp; scenario guidance</p>
            </div>
          </div>

          <div className="flex items-center gap-1">
            <button
              onClick={handleResetChat}
              title="Clear saved conversation"
              aria-label="Clear saved conversation"
              disabled={loading || historyLoading}
              className="p-2 rounded-lg text-[#A0998C] hover:text-white hover:bg-white/10 transition-colors cursor-pointer"
            >
              <RotateCcw className="w-4 h-4" />
            </button>
            <button
              onClick={() => setIsExpanded(!isExpanded)}
              title={isExpanded ? 'Collapse' : 'Expand'}
              className="hidden sm:block p-2 rounded-lg text-[#A0998C] hover:text-white hover:bg-white/10 transition-colors cursor-pointer"
            >
              {isExpanded ? <Minimize2 className="w-4 h-4" /> : <Maximize2 className="w-4 h-4" />}
            </button>
            <button
              onClick={closeGlobalAIChat}
              aria-label="Close Copilot"
              className="p-2 rounded-lg text-[#A0998C] hover:text-white hover:bg-white/10 transition-colors cursor-pointer"
            >
              <X className="w-5 h-5" />
            </button>
          </div>
        </div>

        {/* Grounding Bar */}
        <div className="bg-[#F6F3EC] dark:bg-[#0E1116] border-b border-[#DDD6C7] dark:border-[#242B36] px-4 py-2 flex items-center justify-between text-[11px] text-[#524C42] dark:text-[#A0998C]">
          <div className="flex items-center gap-1.5">
            <TrendingUp className="w-3.5 h-3.5 text-[#15803D] dark:text-[#34D399]" />
            <span>SQL financial state + recalled conversations</span>
          </div>
          <span className="font-semibold text-[#15803D] dark:text-[#34D399]">Your account</span>
        </div>

        {/* Stream */}
        <div className="flex-1 overflow-y-auto p-4 space-y-4 bg-[#F6F3EC]/50 dark:bg-[#0E1116]/40">
          {historyLoading && <p role="status" className="text-xs text-[#6B6458] dark:text-[#A0998C]">Loading saved conversation…</p>}
          {historyError && <p role="alert" className="text-xs text-rose-600">{historyError}</p>}
          {messages.map((msg, index) => {
            const isUser = msg.role === 'user';
            return (
              <motion.div
                key={index}
                initial={{ opacity: 0, y: 6 }}
                animate={{ opacity: 1, y: 0 }}
                transition={{ duration: 0.2 }}
                className={`flex flex-col ${isUser ? 'items-end' : 'items-start'}`}
              >
                <div className={`flex gap-2.5 max-w-[92%] sm:max-w-[88%] ${isUser ? 'flex-row-reverse' : 'flex-row'}`}>
                  <div
                    className={`w-7 h-7 rounded-lg shrink-0 flex items-center justify-center text-xs font-bold ${
                      isUser
                        ? 'bg-[#14191F] dark:bg-[#F3F0EA] text-[#FFFDF9] dark:text-[#0E1116]'
                        : msg.isError
                        ? 'bg-[#D9383A] text-white'
                        : 'bg-[#D96B27] text-white'
                    }`}
                  >
                    {isUser ? <User className="w-4 h-4" /> : <Compass className="w-4 h-4" />}
                  </div>

                  <div
                    className={`px-4 py-3 rounded-2xl border ${msg.simulation ? 'w-full min-w-0' : ''} ${
                      isUser
                        ? 'bg-[#14191F] dark:bg-[#F3F0EA] text-[#FFFDF9] dark:text-[#0E1116] border-[#14191F] dark:border-[#F3F0EA] rounded-tr-none'
                        : msg.isError
                        ? 'bg-[#D9383A]/10 border-[#D9383A]/30 text-[#D9383A] dark:text-[#FB7185] rounded-tl-none'
                        : 'bg-[#FFFDF9] dark:bg-[#151A22] border-[#DDD6C7] dark:border-[#242B36] text-[#14191F] dark:text-[#F3F0EA] rounded-tl-none'
                    }`}
                  >
                    {isUser ? (
                      <p className="text-xs sm:text-sm whitespace-pre-wrap">{msg.content}</p>
                    ) : (
                      <>
                        <InsightStrip metrics={msg.metrics} simulation={msg.simulation} />
                        {msg.generationMode && <p className="text-[10px] font-semibold text-slate-500 mb-1">{msg.generationMode === 'ai' ? 'AI response with retrieved context' : msg.generationMode === 'fallback' ? 'AI unavailable · retrieved records' : 'Calculated from your records'}</p>}
                        {renderFormattedContent(msg.content)}
                        {msg.sources?.length > 0 && <details className="mt-2 text-xs text-slate-600 dark:text-slate-300">
                          <summary className="cursor-pointer font-semibold">Sources ({msg.sources.length})</summary>
                          <ol className="mt-2 space-y-2">
                            {msg.sources.map((source, sourceIndex) => <li key={source.id}>
                              <span className="font-semibold">[{sourceIndex + 1}] {source.title}</span>
                              <p className="break-words whitespace-pre-wrap">{source.excerpt}</p>
                            </li>)}
                          </ol>
                        </details>}
                        {msg.simulation && <DecisionChatChart simulation={msg.simulation} />}
                        {msg.simulation?.decision_request && Number(msg.simulation.buffer_gap) > 0 && <RecoveryPlanner decision={msg.simulation.decision_request} />}
                      </>
                    )}
                  </div>
                </div>

                {/* Clean Pill Action Chips with Line Icons (Zero Emojis) */}
                {!isUser && msg.suggested_actions && msg.suggested_actions.length > 0 && (
                  <div className="flex flex-wrap gap-1.5 mt-2.5 ml-9 max-w-[90%]">
                    {msg.suggested_actions.map((sug, sIdx) => {
                      const text = typeof sug === 'string' ? sug : sug.text;
                      const SugIcon = (typeof sug === 'object' && sug.icon) || ArrowRight;
                      return (
                        <button
                          key={sIdx}
                          onClick={() => handleSendMessage(text)}
                          disabled={loading || historyLoading || Boolean(historyError)}
                          className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full text-[11px] font-semibold bg-[#FFFDF9] hover:bg-[#EDE8DD] dark:bg-[#151A22] dark:hover:bg-[#1E2530] text-[#14191F] dark:text-[#F3F0EA] border border-[#DDD6C7] dark:border-[#242B36] transition-colors cursor-pointer text-left"
                        >
                          <SugIcon className="w-3 h-3 text-[#D96B27] shrink-0" />
                          <span>{text}</span>
                        </button>
                      );
                    })}
                  </div>
                )}
              </motion.div>
            );
          })}

          {/* Typing / Streaming Indicator */}
          {loading && (
            <div className="flex items-center gap-2.5 text-[#6B6458] dark:text-[#A0998C] text-xs ml-9">
              <div className="flex items-center gap-1 px-3 py-2 rounded-2xl bg-[#FFFDF9] dark:bg-[#151A22] border border-[#DDD6C7] dark:border-[#242B36]">
                <span className="w-1.5 h-1.5 rounded-full bg-[#D96B27] animate-bounce" />
                <span className="w-1.5 h-1.5 rounded-full bg-[#D96B27] animate-bounce [animation-delay:0.15s]" />
                <span className="w-1.5 h-1.5 rounded-full bg-[#D96B27] animate-bounce [animation-delay:0.3s]" />
              </div>
              <span>Analyzing your cash-flow telemetry…</span>
            </div>
          )}

          <div ref={messagesEndRef} />
        </div>

        {/* Input Bar */}
        <div className="p-3.5 bg-[#FFFDF9] dark:bg-[#151A22] border-t border-[#DDD6C7] dark:border-[#242B36]">
          <form
            onSubmit={(e) => {
              e.preventDefault();
              handleSendMessage();
            }}
            className="flex items-center gap-2"
          >
            <button
              type="button"
              onClick={toggleRecording}
              title={isRecording ? 'Listening... click to stop' : 'Ask with Voice'}
              className={`p-2.5 rounded-xl transition-all flex items-center justify-center shrink-0 min-h-[44px] min-w-[44px] ${
                isRecording
                  ? 'bg-[#D9383A] text-white animate-pulse'
                  : 'bg-[#F6F3EC] dark:bg-[#0E1116] hover:bg-[#EDE8DD] dark:hover:bg-[#1E2530] text-[#524C42] dark:text-[#A0998C] border border-[#DDD6C7] dark:border-[#242B36]'
              }`}
            >
              {isRecording ? <MicOff className="w-4 h-4" /> : <Mic className="w-4 h-4" />}
            </button>

            <input
              type="text"
              value={input}
              onChange={(e) => setInput(e.target.value)}
              placeholder={
                isRecording
                  ? 'Listening to your question...'
                  : 'Ask about health score, runway, or purchases...'
              }
              maxLength={1500}
              aria-label="Message to financial advisor"
              disabled={loading || historyLoading || Boolean(historyError)}
              className="flex-1 bg-[#F6F3EC] dark:bg-[#0E1116] border border-[#DDD6C7] dark:border-[#242B36] rounded-xl px-3.5 py-2.5 text-xs sm:text-sm text-[#14191F] dark:text-[#F3F0EA] placeholder:text-[#8C8476] focus:outline-none focus:ring-2 focus:ring-[#D96B27]/30 focus:border-[#D96B27]"
            />

            <button
              type="submit"
              disabled={!input.trim() || loading || historyLoading || Boolean(historyError)}
              aria-label="Send message"
              className="p-2.5 rounded-xl bg-[#D96B27] hover:bg-[#C25818] disabled:opacity-45 disabled:cursor-not-allowed text-white transition-colors shrink-0 flex items-center justify-center min-h-[44px] min-w-[44px] cursor-pointer"
            >
              <Send className="w-4 h-4" />
            </button>
          </form>

          <div className="flex items-center justify-between mt-2 px-1 text-[10px] text-[#8C8476]">
            <span>Relevant context is sent to your AI provider</span>
            <span>Press Enter ↵ to send</span>
          </div>
        </div>
      </div>
    </div>
  );
};

export default AIChatAdvisorModal;
