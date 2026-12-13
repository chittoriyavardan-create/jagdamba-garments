import React, { useEffect, useState } from 'react';
import { Calculator, Mic, Save, ShieldCheck, UserPlus } from 'lucide-react';
import { supabase } from '../supabase';
import { money } from '../lib/format';
import { createVoiceTurnController, speakText } from '../lib/voice';

export function VoiceCalculatorView({ onNotice }) {
  const [calcInput, setCalcInput] = useState('');
  const [calcResult, setCalcResult] = useState('');
  const [voiceText, setVoiceText] = useState('');

  function calculate(raw = calcInput) {
    const normalized = String(raw)
      .toLowerCase()
      .replace(/jod do|jodna|plus|add|aur|और|जोड़ दो|जोड़|में से/g, '+')
      .replace(/minus|ghatao|घटाओ|घटा/g, '-')
      .replace(/multiply|into|guna|गुना|गुणा/g, '*')
      .replace(/divide|bhaag|भाग/g, '/')
      .replace(/rupees|रुपये|रुपए|रुपया|rs\.?/g, '')
      .replace(/[^0-9+*/().%\-]/g, ' ')
      .trim();
    const expression = normalized.replace(/\s+/g, '');
    if (!expression || !/^[0-9+*/().%\-]+$/.test(expression)) {
      return onNotice('Samajh nahi aaya. Example: 800 plus 1200 ya 2500 minus 500 bolo.');
    }
    try {
      const tokens = expression.match(/\d+(?:\.\d+)?|[+*/()%\-]/g) || [];
      if (tokens.join('') !== expression) throw Error('invalid');
      const result = Function('"use strict";return (' + expression + ')')();
      if (!Number.isFinite(result)) throw Error('invalid');
      setCalcResult(money(result));
      speakText('Total ' + Math.round(result) + ' rupees', { lang: 'hi-IN' });
    } catch {
      onNotice('Calculation format samajh nahi aaya. Digits ke saath plus, minus, multiply bolo.');
    }
  }

  function speakCalc() {
    const ctrl = createVoiceTurnController({
      lang: 'hi-IN',
      silenceMs: 1400,
      onTurnComplete: (spoken) => {
        setVoiceText(spoken);
        setCalcInput(spoken);
        calculate(spoken);
      },
      onError: (msg) => onNotice(msg),
    });
    ctrl.start('hi-IN');
  }

  return (
    <section className="panel calc-panel">
      <div className="calc-intro">
        <div className="calc-icon">
          <Calculator size={25} />
        </div>
        <div>
          <h3>Shop voice calculator</h3>
          <p>Speak in Hindi or English. Check the result before using it in a bill.</p>
        </div>
      </div>
      <label>Speak or type calculation</label>
      <div className="calc-input">
        <input
          value={calcInput}
          onChange={(e) => setCalcInput(e.target.value)}
          placeholder="Example: 800 plus 1200 minus 200"
          onKeyDown={(e) => e.key === 'Enter' && calculate()}
        />
        <button type="button" className="secondary" onClick={speakCalc}>
          <Mic size={17} /> Speak
        </button>
        <button type="button" className="primary" onClick={() => calculate()}>
          Calculate
        </button>
      </div>
      {voiceText && <p className="muted">Heard: {voiceText}</p>}
      {calcResult && (
        <div className="calc-result">
          <span>Calculated total</span>
          <strong>{calcResult}</strong>
          <button
            type="button"
            className="secondary"
            onClick={() => {
              navigator.clipboard?.writeText(calcResult.replace(/[₹,]/g, ''));
              onNotice('Result copied');
            }}
          >
            Copy result
          </button>
        </div>
      )}
      <div className="examples">
        <b>Try saying:</b>
        <span>“800 plus 1200”</span>
        <span>“2500 minus 500”</span>
        <span>“400 multiply 3”</span>
        <span>“1500 divide 2”</span>
      </div>
    </section>
  );
}

export default function SettingsAndStaffView({
  business,
  profile,
  staff,
  onReloadStaff,
  onReloadAll,
  onNotice,
}) {
  const [staffForm, setStaffForm] = useState({ email: '', password: '', full_name: '' });
  const [creatingStaff, setCreatingStaff] = useState(false);

  const [bizForm, setBizForm] = useState({
    name: business?.name || 'Jagdamba Garments',
    phone: business?.phone || '',
    address: business?.address || '',
    gstin: business?.gstin || '',
    invoice_prefix: business?.invoice_prefix || 'JG',
    default_tax_rate: String(business?.default_tax_rate ?? 0),
    low_stock_threshold: String(business?.low_stock_threshold ?? 5),
  });
  const [savingBiz, setSavingBiz] = useState(false);

  useEffect(() => {
    if (business) {
      setBizForm({
        name: business.name || 'Jagdamba Garments',
        phone: business.phone || '',
        address: business.address || '',
        gstin: business.gstin || '',
        invoice_prefix: business.invoice_prefix || 'JG',
        default_tax_rate: String(business.default_tax_rate ?? 0),
        low_stock_threshold: String(business.low_stock_threshold ?? 5),
      });
    }
  }, [business]);

  async function createStaff(e) {
    e.preventDefault();
    if (!staffForm.email.trim() || staffForm.password.length < 8) {
      return onNotice('Enter staff email and password (minimum 8 characters)');
    }
    setCreatingStaff(true);
    try {
      const { data, error } = await supabase.functions.invoke('create-staff', {
        body: {
          email: staffForm.email.trim(),
          password: staffForm.password,
          full_name: staffForm.full_name.trim() || 'Staff',
        },
      });
      if (error) {
        let detail = error.message || 'Could not create staff';
        try {
          if (error.context) {
            const payload = await error.context.json();
            if (payload?.error) detail = payload.error;
          }
        } catch {
          // ignore
        }
        throw new Error(detail);
      }
      if (data?.error) throw new Error(data.error);
      setStaffForm({ email: '', password: '', full_name: '' });
      onNotice('Staff account created successfully');
      await onReloadStaff();
    } catch (err) {
      onNotice('Staff creation error: ' + err.message);
    } finally {
      setCreatingStaff(false);
    }
  }

  async function saveBusinessSettings(e) {
    e.preventDefault();
    setSavingBiz(true);
    try {
      const { error } = await supabase
        .from('businesses')
        .update({
          name: bizForm.name.trim() || 'Jagdamba Garments',
          phone: bizForm.phone.trim() || null,
          address: bizForm.address.trim() || null,
          gstin: bizForm.gstin.trim() || null,
          invoice_prefix: bizForm.invoice_prefix.trim() || 'JG',
          default_tax_rate: Math.min(100, Math.max(0, Number(bizForm.default_tax_rate || 0))),
          low_stock_threshold: Math.max(0, Math.trunc(Number(bizForm.low_stock_threshold || 5))),
          updated_at: new Date().toISOString(),
        })
        .eq('id', business.id);
      if (error) throw error;
      onNotice('Business & billing settings saved');
      await onReloadAll();
    } catch (err) {
      onNotice('Settings save failed: ' + err.message);
    } finally {
      setSavingBiz(false);
    }
  }

  if (profile.role !== 'owner') {
    return (
      <section className="panel">
        <div className="panelhead">
          <div>
            <h3>Settings &amp; Access</h3>
            <p>Only the shop owner can edit business settings or create staff accounts.</p>
          </div>
          <ShieldCheck size={20} color="#1f4e3d" />
        </div>
      </section>
    );
  }

  return (
    <div className="reports-grid">
      <section className="panel">
        <div className="panelhead">
          <div>
            <h3>Shop &amp; Billing Settings</h3>
            <p>Used on PDF invoices, GST/tax calculation &amp; low-stock alerts</p>
          </div>
        </div>
        <form className="staffform" onSubmit={saveBusinessSettings}>
          <label>Shop Name</label>
          <input
            required
            value={bizForm.name}
            onChange={(e) => setBizForm({ ...bizForm, name: e.target.value })}
          />
          <label>Shop Phone</label>
          <input
            value={bizForm.phone}
            onChange={(e) => setBizForm({ ...bizForm, phone: e.target.value })}
            placeholder="10-digit shop phone"
          />
          <label>Shop Address (printed on PDF invoices)</label>
          <input
            value={bizForm.address}
            onChange={(e) => setBizForm({ ...bizForm, address: e.target.value })}
            placeholder="Main Market, City"
          />
          <div className="form-grid-2">
            <div>
              <label>GSTIN (optional)</label>
              <input
                value={bizForm.gstin}
                onChange={(e) => setBizForm({ ...bizForm, gstin: e.target.value })}
              />
            </div>
            <div>
              <label>Invoice Prefix</label>
              <input
                value={bizForm.invoice_prefix}
                onChange={(e) => setBizForm({ ...bizForm, invoice_prefix: e.target.value })}
                placeholder="JG"
              />
            </div>
            <div>
              <label>Default Tax / GST (%)</label>
              <input
                type="number"
                min="0"
                max="100"
                step="0.5"
                value={bizForm.default_tax_rate}
                onChange={(e) => setBizForm({ ...bizForm, default_tax_rate: e.target.value })}
              />
            </div>
            <div>
              <label>Default Low Stock Threshold</label>
              <input
                type="number"
                min="0"
                value={bizForm.low_stock_threshold}
                onChange={(e) => setBizForm({ ...bizForm, low_stock_threshold: e.target.value })}
              />
            </div>
          </div>
          <button className="primary" disabled={savingBiz}>
            <Save size={16} /> {savingBiz ? 'Saving…' : 'Save Shop Settings'}
          </button>
        </form>
      </section>

      <section className="panel">
        <div className="panelhead">
          <div>
            <h3>Staff Accounts</h3>
            <p>Owner account plus up to 2 staff accounts for this shop.</p>
          </div>
        </div>
        <form className="staffform" onSubmit={createStaff}>
          <label>Staff Name</label>
          <input
            value={staffForm.full_name}
            onChange={(e) => setStaffForm({ ...staffForm, full_name: e.target.value })}
            placeholder="e.g. Rajesh"
          />
          <label>Staff Email *</label>
          <input
            type="email"
            required
            value={staffForm.email}
            onChange={(e) => setStaffForm({ ...staffForm, email: e.target.value })}
            placeholder="staff@example.com"
          />
          <label>Temporary Password (min 8 chars) *</label>
          <input
            type="password"
            minLength={8}
            required
            value={staffForm.password}
            onChange={(e) => setStaffForm({ ...staffForm, password: e.target.value })}
            placeholder="Set a temporary password"
          />
          <button
            className="primary"
            disabled={creatingStaff || staff.filter((x) => x.role === 'staff').length >= 2}
          >
            <UserPlus size={16} /> {creatingStaff ? 'Creating…' : 'Create Staff Account'}
          </button>
        </form>

        <div className="stafflist">
          {staff.map((s) => (
            <div className="paymentrow" key={s.id}>
              <div>
                <b>{s.email || s.full_name || 'Account'}</b>
                <small>
                  {s.role} · {new Date(s.created_at).toLocaleDateString('en-IN')}
                </small>
              </div>
              <span className="rolepill">{s.role}</span>
            </div>
          ))}
        </div>
      </section>
    </div>
  );
}
