import React, { useEffect, useState } from 'react';
import { ExternalLink, MessageCircle, Send, X } from 'lucide-react';
import { supabase } from '../supabase';
import { money } from '../lib/format';

export default function WhatsAppModal({ draft, onClose, onNotice, cloudApiConfigured }) {
  const [phone, setPhone] = useState(draft?.phone || '');
  const [messageType, setMessageType] = useState(draft?.messageType || 'reminder');
  const [message, setMessage] = useState(draft?.message || '');
  const [sending, setSending] = useState(false);
  const [resultInfo, setResultInfo] = useState(null);

  useEffect(() => {
    setPhone(draft?.phone || '');
    setMessageType(draft?.messageType || 'reminder');
    setMessage(draft?.message || '');
    setResultInfo(null);
  }, [draft]);

  if (!draft) return null;

  async function handleSend() {
    if (!phone.trim()) return onNotice('Enter customer mobile number first');
    if (!message.trim()) return onNotice('Message cannot be empty');
    setSending(true);
    setResultInfo(null);
    try {
      const { data, error } = await supabase.functions.invoke('send-whatsapp', {
        body: {
          customerId: draft.customerId || null,
          phone: phone.trim(),
          message: message.trim(),
          messageType,
          action: 'send',
        },
      });
      if (error) throw new Error(error.message || 'WhatsApp request failed');

      if (data?.sent) {
        onNotice(`WhatsApp message sent to ${draft.customerName || phone}`);
        onClose();
        return;
      }

      setResultInfo(data);
    } catch (err) {
      onNotice('WhatsApp error: ' + (err.message || 'Unknown error'));
    } finally {
      setSending(false);
    }
  }

  async function openWhatsAppLink(url) {
    window.open(url, '_blank', 'noopener,noreferrer');
    try {
      await supabase.functions.invoke('send-whatsapp', {
        body: {
          customerId: draft.customerId || null,
          phone: phone.trim(),
          message: message.trim(),
          messageType,
          action: 'log_click_to_chat',
        },
      });
    } catch {
      // non-blocking log
    }
    onNotice('WhatsApp opened — tap Send in WhatsApp to deliver the message.');
    onClose();
  }

  return (
    <div className="overlay" role="dialog" aria-modal="true">
      <div className="modal wide">
        <div className="modalhead">
          <div>
            <h3>WhatsApp Message Preview</h3>
            <p>
              {draft.customerName ? `To: ${draft.customerName}` : 'Customer message'}
              {draft.dueAmount > 0 ? ` · Due: ${money(draft.dueAmount)}` : ''}
            </p>
          </div>
          <button onClick={onClose} aria-label="Close">
            <X size={20} />
          </button>
        </div>

        <div className="wa-status-pill">
          <MessageCircle size={15} />
          <span>
            {cloudApiConfigured
              ? 'Direct WhatsApp messaging enabled'
              : 'Review message below and open WhatsApp on your device to send'}
          </span>
        </div>

        <label>Customer Mobile Number *</label>
        <input
          value={phone}
          onChange={(e) => setPhone(e.target.value)}
          placeholder="10-digit mobile number (e.g. 9876543210)"
          inputMode="tel"
        />

        <label>Message Type</label>
        <select value={messageType} onChange={(e) => setMessageType(e.target.value)}>
          <option value="reminder">Payment Reminder</option>
          <option value="invoice">Invoice Details</option>
          <option value="payment_confirmation">Payment Confirmation</option>
          <option value="custom">Custom Message</option>
        </select>

        <label>Message Preview (Editable before sending)</label>
        <textarea
          rows={6}
          value={message}
          onChange={(e) => setMessage(e.target.value)}
        />

        {resultInfo?.waUrl && (
          <div className="notice wa-fallback-box">
            <p style={{ margin: '0 0 10px' }}>
              {resultInfo.error
                ? `Direct send unavailable (${resultInfo.error}). Open WhatsApp below to send:`
                : 'Your message is ready — tap Open WhatsApp & Send to deliver it.'}
            </p>
            <button
              type="button"
              className="primary full"
              style={{ marginTop: 0 }}
              onClick={() => openWhatsAppLink(resultInfo.waUrl)}
            >
              <ExternalLink size={16} /> Open WhatsApp &amp; Send
            </button>
          </div>
        )}

        {!resultInfo?.waUrl && (
          <div className="modal-actions-row">
            <button type="button" className="secondary" onClick={onClose}>
              Cancel
            </button>
            <button type="button" className="primary" onClick={handleSend} disabled={sending}>
              <Send size={16} />
              {sending ? 'Preparing…' : cloudApiConfigured ? 'Confirm & Send' : 'Confirm & Open WhatsApp'}
            </button>
          </div>
        )}
      </div>
    </div>
  );
}
