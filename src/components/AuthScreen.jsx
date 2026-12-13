import React, { useRef, useState } from 'react';
import { Eye, EyeOff } from 'lucide-react';
import { supabase } from '../supabase';

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export default function AuthScreen() {
  const [view, setView] = useState('signin'); // 'signin' | 'signup'
  const [business, setBusiness] = useState('Jagdamba Garments');
  const [fullName, setFullName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [showPw, setShowPw] = useState(false);
  const [loading, setLoading] = useState(false);
  const [statusMsg, setStatusMsg] = useState({ text: '', isError: false });
  const [errors, setErrors] = useState({ business: '', email: '', password: '' });

  const businessRef = useRef(null);
  const emailRef = useRef(null);
  const passRef = useRef(null);

  const isSignIn = view === 'signin';

  function switchView(next, focusFirst = false) {
    setView(next);
    setStatusMsg({ text: '', isError: false });
    setErrors({ business: '', email: '', password: '' });
    setShowPw(false);
    if (focusFirst) {
      window.setTimeout(() => {
        if (next === 'signin') emailRef.current?.focus();
        else businessRef.current?.focus();
      }, 20);
    }
  }

  async function handleSubmit(e) {
    e.preventDefault();
    const trimmedBiz = business.trim();
    const trimmedEmail = email.trim();

    const bizErr = !isSignIn && trimmedBiz.length < 2 ? 'Enter shop name' : '';
    const emailErr = !EMAIL_RE.test(trimmedEmail) ? 'Enter a valid email' : '';
    const passErr = isSignIn
      ? password
        ? ''
        : 'Password required'
      : password.length >= 8
        ? ''
        : 'Min 8 characters';

    setErrors({ business: bizErr, email: emailErr, password: passErr });
    setStatusMsg({ text: '', isError: false });

    if (bizErr) return businessRef.current?.focus();
    if (emailErr) return emailRef.current?.focus();
    if (passErr) return passRef.current?.focus();

    setLoading(true);
    try {
      if (!isSignIn) {
        const { data, error } = await supabase.auth.signUp({
          email: trimmedEmail,
          password,
          options: {
            data: {
              business_name: trimmedBiz || 'Jagdamba Garments',
              full_name: fullName.trim() || 'Owner',
            },
          },
        });
        if (error) throw error;
        setStatusMsg({
          text: data.session
            ? 'Owner account created. Opening your shop…'
            : 'Account created. Please check your email to confirm, then sign in.',
          isError: false,
        });
      } else {
        const { error } = await supabase.auth.signInWithPassword({
          email: trimmedEmail,
          password,
        });
        if (error) throw error;
      }
    } catch (err) {
      setStatusMsg({ text: err.message || 'Could not sign in', isError: true });
    } finally {
      setLoading(false);
    }
  }

  return (
    <div className="mono-authpage">
      <main className="mono-card" data-view={view} aria-label="Account authentication">
        <nav className="mono-nav" aria-label="Authentication mode">
          <div className="mono-tabs" role="tablist">
            <span className="mono-indicator" aria-hidden="true" />
            <button
              type="button"
              className="mono-tab"
              role="tab"
              aria-selected={isSignIn}
              tabIndex={isSignIn ? 0 : -1}
              onClick={() => switchView('signin')}
            >
              Sign In
            </button>
            <button
              type="button"
              className="mono-tab"
              role="tab"
              aria-selected={!isSignIn}
              tabIndex={!isSignIn ? 0 : -1}
              onClick={() => switchView('signup')}
            >
              Sign Up
            </button>
          </div>
        </nav>

        <aside className="mono-hero" aria-label="Jagdamba Garments">
          <div className="mono-brand">
            <div className="mono-logo">JG</div>
            <div>
              <b>Jagdamba</b>
              <small>GARMENTS</small>
            </div>
          </div>
          <h1>
            {isSignIn ? (
              <>
                Welcome
                <br />
                back
              </>
            ) : (
              <>
                Begin your
                <br />
                shop ledger
              </>
            )}
          </h1>
          <p>
            {isSignIn
              ? 'Sign in to manage billing, customer udhaar, stock, and your smart voice assistant.'
              : 'Create your shop owner account to manage bills, customers, inventory, and reports.'}
          </p>
        </aside>

        <section className="mono-form-wrap" aria-label="Authentication form">
          <form onSubmit={handleSubmit} noValidate>
            <p className="mono-switch-copy">
              <span>{isSignIn ? 'New here? ' : 'Already have an account? '}</span>
              <button
                type="button"
                className="mono-link-btn"
                onClick={() => switchView(isSignIn ? 'signup' : 'signin', true)}
              >
                {isSignIn ? 'Create owner account' : 'Sign In'}
              </button>
            </p>

            {!isSignIn && (
              <>
                <div className={`mono-field ${errors.business ? 'is-invalid' : ''}`}>
                  <label htmlFor="bizInput">
                    Shop / Business Name <span className="mono-field-msg">{errors.business}</span>
                  </label>
                  <input
                    ref={businessRef}
                    id="bizInput"
                    type="text"
                    value={business}
                    onChange={(e) => {
                      setBusiness(e.target.value);
                      setErrors((p) => ({ ...p, business: '' }));
                    }}
                    placeholder="Jagdamba Garments"
                    aria-invalid={Boolean(errors.business)}
                  />
                </div>
                <div className="mono-field">
                  <label htmlFor="ownerNameInput">Owner Name</label>
                  <input
                    id="ownerNameInput"
                    type="text"
                    autoComplete="name"
                    value={fullName}
                    onChange={(e) => setFullName(e.target.value)}
                    placeholder="Your full name"
                  />
                </div>
              </>
            )}

            <div className={`mono-field ${errors.email ? 'is-invalid' : ''}`}>
              <label htmlFor="emailInput">
                Email <span className="mono-field-msg">{errors.email}</span>
              </label>
              <input
                ref={emailRef}
                id="emailInput"
                type="email"
                autoComplete="email"
                autoCapitalize="none"
                spellCheck="false"
                value={email}
                onChange={(e) => {
                  setEmail(e.target.value);
                  setErrors((p) => ({ ...p, email: '' }));
                }}
                placeholder="owner@jagdambagarments.com"
                aria-invalid={Boolean(errors.email)}
                required
              />
            </div>

            <div className={`mono-field ${errors.password ? 'is-invalid' : ''}`}>
              <label htmlFor="passInput">
                Password <span className="mono-field-msg">{errors.password}</span>
              </label>
              <div className="mono-pw-wrap">
                <input
                  ref={passRef}
                  id="passInput"
                  type={showPw ? 'text' : 'password'}
                  autoComplete={isSignIn ? 'current-password' : 'new-password'}
                  value={password}
                  onChange={(e) => {
                    setPassword(e.target.value);
                    setErrors((p) => ({ ...p, password: '' }));
                  }}
                  placeholder={isSignIn ? 'Enter your password' : 'At least 8 characters'}
                  aria-invalid={Boolean(errors.password)}
                  required
                />
                <button
                  type="button"
                  className="mono-eye-btn"
                  aria-label={showPw ? 'Hide password' : 'Show password'}
                  aria-pressed={showPw}
                  onClick={() => setShowPw((v) => !v)}
                >
                  {showPw ? <EyeOff size={16} /> : <Eye size={16} />}
                </button>
              </div>
            </div>

            <button type="submit" className="mono-submit-btn" disabled={loading}>
              {loading ? 'Please wait…' : isSignIn ? 'Sign In' : 'Create Account'}
            </button>

            {statusMsg.text && (
              <p
                className={`mono-status-msg ${statusMsg.isError ? 'is-error' : ''}`}
                role="status"
                aria-live="polite"
              >
                {statusMsg.text}
              </p>
            )}
          </form>
        </section>
      </main>
    </div>
  );
}
