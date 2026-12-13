import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Bot,
  Check,
  Download,
  ExternalLink,
  MessageCircle,
  Mic,
  MicOff,
  Send,
  Sparkles,
  Trash2,
  Volume2,
  VolumeX,
  X,
} from 'lucide-react';
import { supabase } from '../supabase';
import { formatDate, money } from '../lib/format';
import { downloadInvoicePdf } from '../lib/pdf';
import {
  createVoiceTurnController,
  isSpeechRecognitionSupported,
  speakText,
  stopSpeaking,
} from '../lib/voice';

const QUICK_SUGGESTIONS = [
  'Aaj ki total sale batao',
  'Rahul ko 2 jeans 1200 rupaye ki aur ek shirt 800 rupaye ki de do',
  'Jitne customers ka udhaar pending hai unki list dikhao',
  'Low stock items batao',
  'Aaj kitna profit hua?',
  'Last bill dikhao',
];

export default function JagdambaAI({
  open,
  fullPage = false,
  onClose,
  onOpenDrawer,
  business,
  customers,
  onDataChanged,
  onOpenCustomer,
  onNotice,
  aiStatus,
}) {
  const storageKey = `jagdamba_ai_history_${business?.id || 'default'}`;
  const [messages, setMessages] = useState(() => {
    try {
      const saved = localStorage.getItem(storageKey);
      if (saved) return JSON.parse(saved);
    } catch {
      // ignore
    }
    return [
      {
        id: 'welcome',
        role: 'assistant',
        text: 'Namaste! Main Jagdamba AI hoon. Aap bolkar ya likhkar bill bana sakte hain, payment/udhaar note kar sakte hain, stock dekh sakte hain ya business report pooch sakte hain.',
        createdAt: new Date().toISOString(),
      },
    ];
  });

  const [input, setInput] = useState('');
  const [lang, setLang] = useState('hi-IN');
  const [silenceMs, setSilenceMs] = useState(1800);
  const [muted, setMuted] = useState(false);
  const [continuousMode, setContinuousMode] = useState(false);
  const [listening, setListening] = useState(false);
  const [interimTranscript, setInterimTranscript] = useState('');
  const [micLevel, setMicLevel] = useState(0);
  const [thinking, setThinking] = useState(false);
  const [confirmingKey, setConfirmingKey] = useState('');
  const [draftBill, setDraftBill] = useState(null);
  const [providerInfo, setProviderInfo] = useState(aiStatus || null);

  const listEndRef = useRef(null);
  const voiceCtrlRef = useRef(null);
  const continuousRef = useRef(continuousMode);
  const mutedRef = useRef(muted);
  const langRef = useRef(lang);
  const draftBillRef = useRef(draftBill);
  const messagesRef = useRef(messages);

  continuousRef.current = continuousMode;
  mutedRef.current = muted;
  langRef.current = lang;
  draftBillRef.current = draftBill;
  messagesRef.current = messages;

  useEffect(() => {
    if (aiStatus) setProviderInfo(aiStatus);
  }, [aiStatus]);

  useEffect(() => {
    try {
      localStorage.setItem(storageKey, JSON.stringify(messages.slice(-40)));
    } catch {
      // ignore storage quota
    }
    listEndRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [messages, storageKey]);

  useEffect(() => {
    voiceCtrlRef.current = createVoiceTurnController({
      lang,
      silenceMs,
      onTranscriptChange: (t) => setInterimTranscript(t),
      onTurnComplete: (finalText) => {
        setInterimTranscript('');
        if (finalText.trim()) {
          sendMessage(finalText.trim(), 'ai_voice');
        }
      },
      onLevelChange: (lvl) => setMicLevel(lvl),
      onStateChange: (state) => setListening(state === 'listening'),
      onError: (errMsg) => {
        setListening(false);
        setInterimTranscript('');
        onNotice?.(errMsg);
      },
    });
    return () => {
      voiceCtrlRef.current?.stop();
    };
    // Recreate only when lang or silenceMs changes
  }, [lang, silenceMs]);

  function startListening() {
    if (!isSpeechRecognitionSupported()) {
      onNotice?.('Voice input requires Google Chrome / Edge. Aap neeche text box mein type kar sakte hain.');
      return;
    }
    if (listening) return;
    setInterimTranscript('');
    voiceCtrlRef.current?.start(langRef.current);
  }

  function stopListening() {
    setContinuousMode(false);
    const partial = voiceCtrlRef.current?.stop();
    setInterimTranscript('');
    if (partial && partial.trim()) {
      setInput(partial.trim());
    }
  }

  function toggleMic() {
    if (listening) {
      // Send immediately if user already spoke something, otherwise stop
      if (interimTranscript.trim()) {
        voiceCtrlRef.current?.sendNow();
      } else {
        stopListening();
      }
    } else {
      startListening();
    }
  }

  async function sendMessage(rawText, source = 'ai_text') {
    const text = String(rawText ?? input).trim();
    if (!text || thinking) return;

    const userMsg = {
      id: `u_${Date.now()}`,
      role: 'user',
      text,
      source,
      createdAt: new Date().toISOString(),
    };

    const nextHistory = [...messagesRef.current, userMsg];
    setMessages(nextHistory);
    if (source === 'ai_text') setInput('');
    setThinking(true);

    try {
      const { data, error } = await supabase.functions.invoke('jagdamba-ai', {
        body: {
          mode: 'chat',
          message: text,
          language: langRef.current,
          draftBill: draftBillRef.current,
          history: nextHistory
            .filter((m) => m.id !== 'welcome')
            .slice(-10)
            .map((m) => ({ role: m.role, text: m.text })),
        },
      });

      if (error) throw new Error(error.message || 'Could not reach Jagdamba AI');
      if (data?.error) throw new Error(data.error);

      if (data?.aiProvider) setProviderInfo(data.aiProvider);

      if (data?.pendingAction?.type === 'bill_preview') {
        setDraftBill(data.pendingAction);
      }

      if (data?.uiAction?.type === 'open_customer' && data.uiAction.customerId) {
        onOpenCustomer?.(data.uiAction.customerId);
      }

      const aiMsg = {
        id: `a_${Date.now()}`,
        role: 'assistant',
        text: data?.reply || 'Done.',
        pendingAction: data?.pendingAction || null,
        cards: data?.cards || [],
        actionStatus: data?.pendingAction ? 'pending' : null,
        createdAt: new Date().toISOString(),
      };
      setMessages((prev) => [...prev, aiMsg]);

      const toSpeak = data?.spokenReply || data?.reply;
      speakText(toSpeak, {
        lang: langRef.current,
        muted: mutedRef.current,
        onEnd: () => {
          if (continuousRef.current) {
            window.setTimeout(() => {
              if (continuousRef.current) voiceCtrlRef.current?.start(langRef.current);
            }, 350);
          }
        },
      });
    } catch (err) {
      const errText = err.message || 'AI request failed';
      setMessages((prev) => [
        ...prev,
        {
          id: `e_${Date.now()}`,
          role: 'assistant',
          text: `Error: ${errText}`,
          isError: true,
          createdAt: new Date().toISOString(),
        },
      ]);
      onNotice?.(errText);
    } finally {
      setThinking(false);
    }
  }

  function updatePendingField(msgId, updater) {
    setMessages((prev) =>
      prev.map((m) => {
        if (m.id !== msgId || !m.pendingAction) return m;
        const nextAction = updater(m.pendingAction);
        if (nextAction.type === 'bill_preview') {
          const subtotal = Number(
            (nextAction.items || []).reduce((s, it) => s + Number(it.quantity || 0) * Number(it.rate || 0), 0).toFixed(2),
          );
          const discount = Math.min(subtotal, Math.max(0, Number(nextAction.discount || 0)));
          const taxable = Math.max(0, subtotal - discount);
          const taxRate = Math.max(0, Number(nextAction.taxRate || 0));
          const taxAmount = Number(((taxable * taxRate) / 100).toFixed(2));
          const total = Number((taxable + taxAmount).toFixed(2));
          const paidAmount = Math.min(total, Math.max(0, Number(nextAction.paidAmount || 0)));
          const balance = Number((total - paidAmount).toFixed(2));
          const updated = {
            ...nextAction,
            subtotal,
            discount,
            taxAmount,
            total,
            paidAmount,
            balance,
            projectedTotalDue: Number(((nextAction.previousDue || 0) + balance).toFixed(2)),
          };
          setDraftBill(updated);
          return { ...m, pendingAction: updated };
        }
        return { ...m, pendingAction: nextAction };
      }),
    );
  }

  async function confirmAction(msgId, action) {
    if (!action || confirmingKey) return;
    setConfirmingKey(msgId);

    try {
      if (action.type === 'whatsapp_preview') {
        if (!String(action.phone || '').trim()) {
          throw new Error('Customer mobile number is required before sending WhatsApp');
        }
        const { data, error } = await supabase.functions.invoke('send-whatsapp', {
          body: {
            customerId: action.customerId || null,
            phone: action.phone,
            message: action.message,
            messageType: action.messageType || 'custom',
            action: 'send',
          },
        });
        if (error) throw new Error(error.message);

        setMessages((prev) =>
          prev.map((m) =>
            m.id === msgId
              ? {
                  ...m,
                  actionStatus: data?.sent ? 'confirmed' : 'link_ready',
                  actionResult: data,
                }
              : m,
          ),
        );

        if (data?.sent) {
          onNotice?.(`WhatsApp sent to ${action.customerName}!`);
          speakText(`${action.customerName} ko WhatsApp message bhej diya gaya.`, {
            lang: langRef.current,
            muted: mutedRef.current,
          });
        } else {
          onNotice?.('Tap "Open WhatsApp & Send" below to send this message.');
        }
        return;
      }

      const { data, error } = await supabase.functions.invoke('jagdamba-ai', {
        body: {
          mode: 'execute_action',
          actionPayload: { ...action, source: 'ai_voice' },
        },
      });
      if (error) throw new Error(error.message);
      if (data?.error) throw new Error(data.error);

      if (action.type === 'bill_preview') setDraftBill(null);

      setMessages((prev) =>
        prev.map((m) =>
          m.id === msgId
            ? {
                ...m,
                actionStatus: 'confirmed',
                actionResult: data,
              }
            : m,
        ),
      );

      onNotice?.(data?.message || 'Action confirmed & saved');
      speakText(data?.message || 'Save ho gaya.', { lang: langRef.current, muted: mutedRef.current });
      await onDataChanged?.();
    } catch (err) {
      onNotice?.('Could not confirm: ' + (err.message || 'Unknown error'));
    } finally {
      setConfirmingKey('');
    }
  }

  function cancelAction(msgId, action) {
    if (action?.type === 'bill_preview') setDraftBill(null);
    setMessages((prev) =>
      prev.map((m) => (m.id === msgId ? { ...m, actionStatus: 'cancelled' } : m)),
    );
  }

  function clearHistory() {
    stopSpeaking();
    setDraftBill(null);
    const fresh = [
      {
        id: 'welcome_' + Date.now(),
        role: 'assistant',
        text: 'Conversation cleared. Boliye aaj main aapki kya madad karun?',
        createdAt: new Date().toISOString(),
      },
    ];
    setMessages(fresh);
  }

  const waveformBars = useMemo(() => {
    const base = [0.35, 0.65, 0.95, 0.7, 0.45, 0.85, 0.55];
    return base.map((b, i) => Math.max(18, Math.round((listening ? 22 + micLevel * 78 * b : 16) + (i % 2) * 4)));
  }, [listening, micLevel]);

  const panelBody = (
    <div className={`ai-shell ${fullPage ? 'ai-full' : 'ai-drawer'}`}>
      <div className="ai-header">
        <div className="ai-title">
          <div className={`ai-avatar ${listening ? 'pulsing' : ''}`}>
            <Sparkles size={18} />
          </div>
          <div>
            <h3>JAGDAMBA AI</h3>
            <small>
              {listening
                ? 'Listening… speak naturally'
                : thinking
                  ? 'Checking shop records…'
                  : 'Smart Voice & Business Assistant'}
            </small>
          </div>
        </div>
        <div className="ai-head-controls">
          <button
            type="button"
            className={`iconbtn ${muted ? '' : 'active-pill'}`}
            onClick={() => {
              if (!muted) stopSpeaking();
              setMuted((m) => !m);
            }}
            title={muted ? 'Unmute AI voice' : 'Mute AI voice'}
          >
            {muted ? <VolumeX size={16} /> : <Volume2 size={16} />}
          </button>
          <button type="button" className="iconbtn" onClick={clearHistory} title="Clear conversation">
            <Trash2 size={16} />
          </button>
          {!fullPage && (
            <button type="button" className="iconbtn" onClick={onClose} aria-label="Close assistant">
              <X size={17} />
            </button>
          )}
        </div>
      </div>

      <div className="ai-settings-bar">
        <select value={lang} onChange={(e) => setLang(e.target.value)} aria-label="Voice language">
          <option value="hi-IN">Hinglish / Hindi (hi-IN)</option>
          <option value="en-IN">Indian English (en-IN)</option>
          <option value="en-US">English (en-US)</option>
        </select>
        <select
          value={silenceMs}
          onChange={(e) => setSilenceMs(Number(e.target.value))}
          aria-label="Turn silence threshold"
          title="Silence pause before AI finishes your turn"
        >
          <option value={1200}>Pause: 1.2s (Fast)</option>
          <option value={1800}>Pause: 1.8s (Balanced)</option>
          <option value={2500}>Pause: 2.5s (Relaxed)</option>
        </select>
        <label className="ai-cont-toggle">
          <input
            type="checkbox"
            checked={continuousMode}
            onChange={(e) => setContinuousMode(e.target.checked)}
          />
          <span>Continuous</span>
        </label>
      </div>

      <div className="ai-messages">
        {messages.map((m) => (
          <div key={m.id} className={`ai-msg ${m.role === 'user' ? 'user' : 'assistant'} ${m.isError ? 'err' : ''}`}>
            <div className="ai-bubble">
              {m.role === 'assistant' && (
                <div className="ai-bubble-tag">
                  <Bot size={13} /> Jagdamba AI
                </div>
              )}
              <div className="ai-text">{m.text}</div>

              {/* Read-only data cards */}
              {Array.isArray(m.cards) &&
                m.cards.map((card, idx) => (
                  <AiDataCard
                    key={idx}
                    card={card}
                    business={business}
                    customers={customers}
                    onNotice={onNotice}
                    onOpenCustomer={onOpenCustomer}
                  />
                ))}

              {/* Interactive confirmation preview card */}
              {m.pendingAction && (
                <AiPendingActionCard
                  action={m.pendingAction}
                  status={m.actionStatus}
                  result={m.actionResult}
                  busy={confirmingKey === m.id}
                  business={business}
                  customers={customers}
                  onUpdate={(updater) => updatePendingField(m.id, updater)}
                  onConfirm={() => confirmAction(m.id, m.pendingAction)}
                  onCancel={() => cancelAction(m.id, m.pendingAction)}
                  onNotice={onNotice}
                />
              )}
            </div>
          </div>
        ))}

        {thinking && (
          <div className="ai-msg assistant">
            <div className="ai-bubble typing">Checking shop data…</div>
          </div>
        )}
        <div ref={listEndRef} />
      </div>

      {listening && (
        <div className="ai-listening-strip">
          <div className="ai-waveform" aria-hidden="true">
            {waveformBars.map((h, idx) => (
              <span key={idx} style={{ height: `${Math.min(28, h * 0.3)}px` }} />
            ))}
          </div>
          <div className="ai-interim">
            {interimTranscript || 'Bolna shuru karein… (pause karne par automatic send hoga)'}
          </div>
          {interimTranscript && (
            <button type="button" className="primary small-btn" onClick={() => voiceCtrlRef.current?.sendNow()}>
              Send Now
            </button>
          )}
        </div>
      )}

      <div className="ai-chips">
        {QUICK_SUGGESTIONS.map((s) => (
          <button key={s} type="button" className="ai-chip" onClick={() => sendMessage(s, 'ai_text')} disabled={thinking}>
            {s}
          </button>
        ))}
      </div>

      <form
        className="ai-composer"
        onSubmit={(e) => {
          e.preventDefault();
          sendMessage(input, 'ai_text');
        }}
      >
        <button
          type="button"
          className={`ai-mic-btn ${listening ? 'listening' : ''}`}
          onClick={toggleMic}
          aria-label={listening ? 'Stop listening' : 'Start voice input'}
          title={listening ? 'Stop / Send voice' : 'Tap to speak'}
        >
          {listening ? <MicOff size={20} /> : <Mic size={20} />}
        </button>
        <input
          value={input}
          onChange={(e) => setInput(e.target.value)}
          placeholder="Boliye ya type karein… (Hindi / Hinglish / English)"
          disabled={thinking}
        />
        <button type="submit" className="primary ai-send-btn" disabled={!input.trim() || thinking} aria-label="Send">
          <Send size={17} />
        </button>
      </form>
    </div>
  );

  if (fullPage) {
    return panelBody;
  }

  return (
    <>
      {!open && (
        <button
          type="button"
          className={`ai-fab ${listening ? 'listening' : ''}`}
          onClick={onOpenDrawer}
          aria-label="Open Jagdamba AI Voice Assistant"
        >
          <Mic size={22} />
          <span>Jagdamba AI</span>
        </button>
      )}
      {open && (
        <div className="ai-overlay" onClick={onClose}>
          <div className="ai-drawer-wrap" onClick={(e) => e.stopPropagation()}>
            {panelBody}
          </div>
        </div>
      )}
    </>
  );
}

function AiDataCard({ card, business, customers, onNotice, onOpenCustomer }) {
  if (!card) return null;

  if (card.type === 'sale_detail' && card.sale) {
    const s = card.sale;
    const cust = customers.find((c) => c.id === s.customer_id) || { name: s.customer_name, phone: '' };
    return (
      <div className="ai-card">
        <div className="ai-card-head">
          <strong>Bill #{s.invoice_number || s.id.slice(0, 8)}</strong>
          <span>{formatDate(s.created_at)}</span>
        </div>
        <div className="ai-card-sub">Customer: {cust.name}</div>
        {(s.items || []).map((it, i) => (
          <div key={i} className="ai-kv">
            <span>
              {it.item_name} × {it.quantity}
            </span>
            <b>{money(it.line_total)}</b>
          </div>
        ))}
        <div className="ai-kv total">
          <span>Total (Paid {money(s.paid_amount)})</span>
          <strong>{money(s.total)}</strong>
        </div>
        <div className="ai-card-actions">
          <button
            type="button"
            className="secondary small-btn"
            onClick={async () => {
              try {
                await downloadInvoicePdf(s, cust, business);
                onNotice?.('Invoice PDF ready');
              } catch (err) {
                onNotice?.('PDF error: ' + (err?.message || 'Failed'));
              }
            }}
          >
            <Download size={14} /> Download PDF
          </button>
        </div>
      </div>
    );
  }

  if (card.type === 'pending_udhaar_list') {
    const list = card.customers || [];
    return (
      <div className="ai-card">
        <div className="ai-card-head">
          <strong>Pending Udhaar ({list.length})</strong>
          <b className="due">{money(card.totalPending)}</b>
        </div>
        {list.length ? (
          list.slice(0, 8).map((c) => (
            <div key={c.id} className="ai-kv clickrow" onClick={() => onOpenCustomer?.(c.id)}>
              <span>
                {c.name} {c.phone ? `(${c.phone})` : ''}
              </span>
              <b className="due">{money(c.balance)}</b>
            </div>
          ))
        ) : (
          <small className="muted">No pending udhaar.</small>
        )}
      </div>
    );
  }

  if (card.type === 'top_customers') {
    return (
      <div className="ai-card">
        <div className="ai-card-head">
          <strong>Top Customers</strong>
        </div>
        {(card.customers || []).map((c, idx) => (
          <div key={c.id} className="ai-kv">
            <span>
              {idx + 1}. {c.name}
            </span>
            <b>{money(c.total_sales)}</b>
          </div>
        ))}
      </div>
    );
  }

  if (card.type === 'top_products') {
    return (
      <div className="ai-card">
        <div className="ai-card-head">
          <strong>Top Selling Products</strong>
        </div>
        {(card.products || []).map((p, idx) => (
          <div key={idx} className="ai-kv">
            <span>
              {idx + 1}. {p.name} ({p.qty} pcs)
            </span>
            <b>{money(p.revenue)}</b>
          </div>
        ))}
      </div>
    );
  }

  if (card.type === 'inventory_list') {
    const items = card.items || [];
    return (
      <div className="ai-card">
        <div className="ai-card-head">
          <strong>{card.title || 'Stock'}</strong>
          <span>{items.length} items</span>
        </div>
        {items.length ? (
          items.slice(0, 10).map((it) => (
            <div key={it.id} className="ai-kv">
              <span>
                {it.name} {it.color ? `· ${it.color}` : ''} {it.size ? `(${it.size})` : ''}
              </span>
              <b className={it.quantity <= it.low_stock_threshold ? 'due' : 'paid'}>
                {it.quantity} pcs · {money(it.selling_price)}
              </b>
            </div>
          ))
        ) : (
          <small className="muted">No matching items.</small>
        )}
      </div>
    );
  }

  if (card.type === 'customer_ledger' && card.customer) {
    const c = card.customer;
    return (
      <div className="ai-card">
        <div className="ai-card-head">
          <strong>{c.name}</strong>
          <b className={c.balance > 0 ? 'due' : 'paid'}>{money(c.balance)} due</b>
        </div>
        <div className="ai-card-sub">
          Sales: {money(c.total_sales)} · Paid: {money(c.total_paid)}
        </div>
        {(card.payments || []).slice(0, 4).map((p) => (
          <div key={p.id} className="ai-kv">
            <span>
              Paid ({p.paid_on} · {p.payment_method})
            </span>
            <b className="paid">{money(p.amount)}</b>
          </div>
        ))}
        <div className="ai-card-actions">
          <button type="button" className="secondary small-btn" onClick={() => onOpenCustomer?.(c.id)}>
            Open Full Account
          </button>
        </div>
      </div>
    );
  }

  if (card.type === 'payment_report') {
    return (
      <div className="ai-card">
        <div className="ai-card-head">
          <strong>{card.title}</strong>
          <b className="paid">{money(card.total)}</b>
        </div>
        {(card.payments || []).slice(0, 8).map((p) => (
          <div key={p.id} className="ai-kv">
            <span>
              {p.customer_name} ({p.paid_on})
            </span>
            <b className="paid">{money(p.amount)}</b>
          </div>
        ))}
      </div>
    );
  }

  if (card.type === 'business_summary' && card.report) {
    const r = card.report;
    return (
      <div className="ai-card">
        <div className="ai-card-head">
          <strong>Business Snapshot</strong>
          <span>{r.todayDate}</span>
        </div>
        <div className="ai-kv">
          <span>Today Sales ({r.today.billsCount} bills)</span>
          <b>{money(r.today.salesTotal)}</b>
        </div>
        <div className="ai-kv">
          <span>Today Collections</span>
          <b className="paid">{money(r.today.collections)}</b>
        </div>
        <div className="ai-kv">
          <span>Total Pending Udhaar</span>
          <b className="due">{money(r.totalPendingUdhaar)}</b>
        </div>
        <div className="ai-kv">
          <span>Month Sales</span>
          <b>{money(r.thisMonthSummary.salesTotal)}</b>
        </div>
      </div>
    );
  }

  return null;
}

function AiPendingActionCard({ action, status, result, busy, business, customers, onUpdate, onConfirm, onCancel, onNotice }) {
  const isDone = status === 'confirmed';
  const isCancelled = status === 'cancelled';

  if (action.type === 'bill_preview') {
    const savedSale = result?.sale;
    return (
      <div className="ai-card action-card">
        <div className="ai-card-head">
          <strong>Bill Preview {action.isNewCustomer ? '(New Customer)' : ''}</strong>
          <span className={`status-tag ${status || 'pending'}`}>
            {isDone ? 'Saved' : isCancelled ? 'Cancelled' : 'Confirm Required'}
          </span>
        </div>
        <div className="ai-card-sub">
          Customer: <b>{action.customerName}</b> {action.phone ? `(${action.phone})` : ''}
        </div>
        {(action.items || []).map((it, idx) => (
          <div key={idx} className="ai-kv">
            <span>
              {it.item_name} ({it.quantity} × {money(it.rate)})
            </span>
            <b>{money(it.line_total)}</b>
          </div>
        ))}
        <div className="ai-kv">
          <span>Subtotal</span>
          <span>{money(action.subtotal)}</span>
        </div>
        {action.discount > 0 && (
          <div className="ai-kv">
            <span>Discount</span>
            <span className="paid">- {money(action.discount)}</span>
          </div>
        )}
        {action.taxAmount > 0 && (
          <div className="ai-kv">
            <span>Tax ({action.taxRate}%)</span>
            <span>{money(action.taxAmount)}</span>
          </div>
        )}
        <div className="ai-kv total">
          <span>Grand Total</span>
          <strong>{money(action.total)}</strong>
        </div>

        {!isDone && !isCancelled && (
          <div className="ai-inline-edits">
            {action.isNewCustomer && (
              <input
                value={action.phone || ''}
                onChange={(e) => onUpdate((a) => ({ ...a, phone: e.target.value }))}
                placeholder="Customer phone (optional)"
                inputMode="tel"
              />
            )}
            <div className="ai-edit-row">
              <label>
                Paid Now (₹)
                <input
                  type="number"
                  min="0"
                  max={action.total}
                  value={action.paidAmount}
                  onChange={(e) => onUpdate((a) => ({ ...a, paidAmount: Number(e.target.value || 0) }))}
                />
              </label>
              <label>
                Mode
                <select
                  value={action.paymentMethod || 'cash'}
                  onChange={(e) => onUpdate((a) => ({ ...a, paymentMethod: e.target.value }))}
                >
                  <option value="cash">Cash</option>
                  <option value="upi">UPI</option>
                  <option value="card">Card</option>
                  <option value="bank_transfer">Bank</option>
                </select>
              </label>
            </div>
          </div>
        )}

        <div className="ai-kv">
          <span>Balance Due on Bill</span>
          <b className={action.balance > 0 ? 'due' : 'paid'}>{money(action.balance)}</b>
        </div>

        {!isDone && !isCancelled && (
          <div className="ai-card-actions">
            <button type="button" className="primary small-btn" onClick={onConfirm} disabled={busy}>
              <Check size={14} /> {busy ? 'Saving…' : 'Confirm & Save Bill'}
            </button>
            <button type="button" className="secondary small-btn" onClick={onCancel} disabled={busy}>
              Cancel
            </button>
          </div>
        )}

        {isDone && savedSale && (
          <div className="ai-card-actions">
            <button
              type="button"
              className="primary small-btn"
              onClick={async () => {
                try {
                  const c = customers.find((x) => x.id === savedSale.customer_id) || savedSale.customers || { name: action.customerName, phone: action.phone };
                  await downloadInvoicePdf(savedSale, c, business);
                  onNotice?.('PDF Invoice ready');
                } catch (err) {
                  onNotice?.('PDF error: ' + (err?.message || 'Failed'));
                }
              }}
            >
              <Download size={14} /> Download PDF Invoice
            </button>
          </div>
        )}
      </div>
    );
  }

  if (action.type === 'payment_preview' || action.type === 'udhaar_preview') {
    const isPay = action.type === 'payment_preview';
    return (
      <div className="ai-card action-card">
        <div className="ai-card-head">
          <strong>{isPay ? 'Payment Receipt Preview' : 'Udhaar Entry Preview'}</strong>
          <span className={`status-tag ${status || 'pending'}`}>{isDone ? 'Saved' : isCancelled ? 'Cancelled' : 'Confirm'}</span>
        </div>
        <div className="ai-kv">
          <span>Customer</span>
          <b>{action.customerName}</b>
        </div>
        <div className="ai-kv">
          <span>Amount</span>
          <strong className={isPay ? 'paid' : 'due'}>{money(action.amount)}</strong>
        </div>
        {isPay && (
          <div className="ai-kv">
            <span>Method / Date</span>
            <span>
              {(action.paymentMethod || 'cash').toUpperCase()} · {action.paidOn}
            </span>
          </div>
        )}
        <div className="ai-kv">
          <span>Balance Update</span>
          <b>
            {money(action.currentBalance)} → {money(action.newBalance)}
          </b>
        </div>
        {!isDone && !isCancelled && (
          <div className="ai-card-actions">
            <button type="button" className="primary small-btn" onClick={onConfirm} disabled={busy}>
              <Check size={14} /> {busy ? 'Saving…' : isPay ? 'Confirm Payment' : 'Confirm Add Udhaar'}
            </button>
            <button type="button" className="secondary small-btn" onClick={onCancel} disabled={busy}>
              Cancel
            </button>
          </div>
        )}
      </div>
    );
  }

  if (action.type === 'customer_create_preview' || action.type === 'customer_update_preview') {
    const isCreate = action.type === 'customer_create_preview';
    return (
      <div className="ai-card action-card">
        <div className="ai-card-head">
          <strong>{isCreate ? 'New Customer Preview' : 'Update Customer Preview'}</strong>
          <span className={`status-tag ${status || 'pending'}`}>{isDone ? 'Saved' : isCancelled ? 'Cancelled' : 'Confirm'}</span>
        </div>
        <div className="ai-kv">
          <span>Name</span>
          <b>{action.name}</b>
        </div>
        {!isDone && !isCancelled && (
          <div className="ai-inline-edits">
            <input
              value={isCreate ? action.phone || '' : action.newPhone || ''}
              onChange={(e) =>
                onUpdate((a) => (isCreate ? { ...a, phone: e.target.value } : { ...a, newPhone: e.target.value }))
              }
              placeholder="Enter 10-digit mobile number"
              inputMode="tel"
            />
          </div>
        )}
        {!isDone && !isCancelled && (
          <div className="ai-card-actions">
            <button type="button" className="primary small-btn" onClick={onConfirm} disabled={busy}>
              <Check size={14} /> {busy ? 'Saving…' : 'Confirm & Save'}
            </button>
            <button type="button" className="secondary small-btn" onClick={onCancel} disabled={busy}>
              Cancel
            </button>
          </div>
        )}
      </div>
    );
  }

  if (action.type === 'stock_update_preview' || action.type === 'inventory_price_update') {
    const isPrice = action.type === 'inventory_price_update';
    return (
      <div className="ai-card action-card">
        <div className="ai-card-head">
          <strong>{isPrice ? 'Price Update Preview' : action.isNewItem ? 'New Inventory Item' : 'Stock Update Preview'}</strong>
          <span className={`status-tag ${status || 'pending'}`}>{isDone ? 'Saved' : isCancelled ? 'Cancelled' : 'Confirm'}</span>
        </div>
        <div className="ai-kv">
          <span>Product</span>
          <b>{action.name}</b>
        </div>
        {isPrice ? (
          <div className="ai-kv">
            <span>Selling Price</span>
            <b>
              {money(action.oldPrice)} → {money(action.newPrice)}
            </b>
          </div>
        ) : (
          <>
            <div className="ai-kv">
              <span>Stock Change</span>
              <b>
                {action.currentQty} + ({action.addQty}) = {action.currentQty + action.addQty} pcs
              </b>
            </div>
            {action.isNewItem && !isDone && !isCancelled && (
              <div className="ai-inline-edits">
                <div className="ai-edit-row">
                  <label>
                    Purchase ₹
                    <input
                      type="number"
                      min="0"
                      value={action.purchasePrice}
                      onChange={(e) => onUpdate((a) => ({ ...a, purchasePrice: Number(e.target.value || 0) }))}
                    />
                  </label>
                  <label>
                    Selling ₹
                    <input
                      type="number"
                      min="0"
                      value={action.sellingPrice}
                      onChange={(e) => onUpdate((a) => ({ ...a, sellingPrice: Number(e.target.value || 0) }))}
                    />
                  </label>
                </div>
              </div>
            )}
          </>
        )}
        {!isDone && !isCancelled && (
          <div className="ai-card-actions">
            <button type="button" className="primary small-btn" onClick={onConfirm} disabled={busy}>
              <Check size={14} /> {busy ? 'Saving…' : 'Confirm Update'}
            </button>
            <button type="button" className="secondary small-btn" onClick={onCancel} disabled={busy}>
              Cancel
            </button>
          </div>
        )}
      </div>
    );
  }

  if (action.type === 'whatsapp_preview') {
    const waUrl = result?.waUrl;
    return (
      <div className="ai-card action-card">
        <div className="ai-card-head">
          <strong>WhatsApp Message Preview</strong>
          <span className={`status-tag ${status || 'pending'}`}>
            {status === 'confirmed' ? 'Sent' : status === 'link_ready' ? 'Link Ready' : isCancelled ? 'Cancelled' : 'Confirm'}
          </span>
        </div>
        <div className="ai-card-sub">
          To: <b>{action.customerName}</b> ({action.phone || 'Missing phone'})
        </div>
        {!isDone && !isCancelled && status !== 'link_ready' && (
          <div className="ai-inline-edits">
            <input
              value={action.phone || ''}
              onChange={(e) => onUpdate((a) => ({ ...a, phone: e.target.value }))}
              placeholder="10-digit WhatsApp number"
              inputMode="tel"
            />
            <textarea
              rows={4}
              value={action.message}
              onChange={(e) => onUpdate((a) => ({ ...a, message: e.target.value }))}
            />
          </div>
        )}
        {status === 'link_ready' && waUrl && (
          <div className="ai-card-actions">
            <button
              type="button"
              className="primary small-btn"
              onClick={() => {
                window.open(waUrl, '_blank', 'noopener,noreferrer');
                supabase.functions.invoke('send-whatsapp', {
                  body: {
                    customerId: action.customerId,
                    phone: action.phone,
                    message: action.message,
                    messageType: action.messageType,
                    action: 'log_click_to_chat',
                  },
                });
              }}
            >
              <ExternalLink size={14} /> Open WhatsApp &amp; Send
            </button>
          </div>
        )}
        {!isDone && !isCancelled && status !== 'link_ready' && (
          <div className="ai-card-actions">
            <button type="button" className="primary small-btn" onClick={onConfirm} disabled={busy}>
              <MessageCircle size={14} /> {busy ? 'Preparing…' : 'Confirm & Send'}
            </button>
            <button type="button" className="secondary small-btn" onClick={onCancel} disabled={busy}>
              Cancel
            </button>
          </div>
        )}
      </div>
    );
  }

  return null;
}
