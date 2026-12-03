import React, { useState, useEffect } from 'react';
import { CheckCircle, ShieldCheck, Loader2, AlertTriangle } from 'lucide-react';
import { userApi } from '@/src/Endpoints/userApi';
import { useToast } from '@/src/Hooks/useToast';
import { ForgotPasswordModal } from '@/src/Features/Auth/components/ForgotPasswordModal';
import { ensureCsrfToken } from '@/src/Libs/apiClient';

interface AuthErrorShape {
  message?: unknown;
  retryAfter?: unknown;
  status?: unknown;
}

function asAuthErrorShape(err: unknown): AuthErrorShape {
  return typeof err === 'object' && err !== null ? (err as AuthErrorShape) : {};
}

function parseThrottleSeconds(err: unknown): number {
  const errObj = asAuthErrorShape(err);
  if (typeof errObj.retryAfter === 'number' && errObj.retryAfter > 0) {
    return Math.ceil(errObj.retryAfter);
  }
  const msg = String(errObj.message || '');
  const minSecMatch = msg.match(/(\d+)\s*m\s*(\d+)\s*s/i);
  if (minSecMatch) {
    const total = Number(minSecMatch[1]) * 60 + Number(minSecMatch[2]);
    if (total > 0) return total;
  }
  const secMatch = msg.match(/(\d+)\s*(?:seconds?|secs?|s)\b/i);
  if (secMatch) {
    const secs = Number(secMatch[1]);
    if (secs > 0) return secs;
  }
  return 60;
}

function getSafeAuthErrorMessage(err: unknown): string {
  const errObj = asAuthErrorShape(err);
  const msg = typeof errObj.message === 'string' ? errObj.message.trim() : '';
  if (!msg || msg.startsWith('{') || msg.startsWith('[') || msg.length > 200 || /^HTTP Error \d+$/i.test(msg)) {
    return 'Invalid username or password. Please try again.';
  }
  return msg;
}

export function LoginForm() {
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [captchaNum1, setCaptchaNum1] = useState(0);
  const [captchaNum2, setCaptchaNum2] = useState(0);
  const [captchaInput, setCaptchaInput] = useState('');
  const [isLoading, setIsLoading] = useState(false);
  const [showPassword, setShowPassword] = useState(false);
  const [isForgotModalOpen, setIsForgotModalOpen] = useState(false);
  const [rememberMe, setRememberMe] = useState(false);
  const [lockoutSeconds, setLockoutSeconds] = useState(0);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const { showToast } = useToast();

  const [verificationState, setVerificationState] = useState<'idle' | 'solving' | 'verified'>('idle');

  // Initialize Captcha and Remember Me (username only; never store passwords or tokens)
  useEffect(() => {
    setCaptchaNum1(Math.floor(Math.random() * 10) + 1);
    setCaptchaNum2(Math.floor(Math.random() * 10) + 1);
    
    const remembered = localStorage.getItem('jrmsu_admin_remember_me');
    if (remembered) {
      try {
        const parsed = JSON.parse(remembered);
        if (parsed && typeof parsed === 'object') {
          if (typeof parsed.username === 'string' && parsed.username) {
            setUsername(parsed.username);
            setRememberMe(true);
          }
          // Scrub any legacy plaintext password or auth secret from localStorage
          if ('password' in parsed || 'token' in parsed || 'secret' in parsed) {
            if (typeof parsed.username === 'string' && parsed.username) {
              localStorage.setItem('jrmsu_admin_remember_me', JSON.stringify({ username: parsed.username }));
            } else {
              localStorage.removeItem('jrmsu_admin_remember_me');
            }
          }
        }
      } catch (e) {
        localStorage.removeItem('jrmsu_admin_remember_me');
      }
    }
  }, []);

  useEffect(() => {
    if (lockoutSeconds <= 0) return;
    const timer = setInterval(() => {
      setLockoutSeconds(prev => (prev > 1 ? prev - 1 : 0));
    }, 1000);
    return () => clearInterval(timer);
  }, [lockoutSeconds]);

  useEffect(() => {
    if (verificationState === 'solving' && captchaInput === (captchaNum1 + captchaNum2).toString()) {
      setTimeout(() => setVerificationState('verified'), 300);
    }
  }, [captchaInput, captchaNum1, captchaNum2, verificationState]);

  const handleVerifyClick = () => {
    if (verificationState === 'idle') {
      setVerificationState('solving');
    }
  };

  const isHuman = verificationState === 'verified';

  const handleLogin = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!isHuman || lockoutSeconds > 0) return;
    
    // Autofill fix: Read directly from DOM to handle browser autofill bypassing React's onChange
    const actualUsername = ((document.getElementById('username') as HTMLInputElement)?.value || username).trim();
    const actualPassword = (document.getElementById('password') as HTMLInputElement)?.value || password;

    if (!actualUsername || !actualPassword) {
      setErrorMessage('Please enter both your username and password.');
      showToast('Please enter both your username and password.', 'error');
      return;
    }

    setErrorMessage(null);
    setIsLoading(true);
    
    try {
      await ensureCsrfToken(); // Ensure CSRF token is present before POST
      await userApi.login({ username: actualUsername, password: actualPassword });
      
      if (rememberMe) {
        localStorage.setItem('jrmsu_admin_remember_me', JSON.stringify({ username: actualUsername }));
      } else {
        localStorage.removeItem('jrmsu_admin_remember_me');
      }

      showToast('Login successful', 'success');
      
      // Reset activity timestamp upon successful login to prevent immediate timeout
      localStorage.setItem('admin_last_activity', Date.now().toString());

      // Force a full page reload to flush any stale SPA state or chunk hashes,
      // especially if the server was recently restarted.
      window.location.href = '/admin';
    } catch (err: unknown) {
      const errObj = asAuthErrorShape(err);
      const rawMessage = String(errObj.message || '');
      const isThrottled =
        errObj.status === 429 ||
        /too many|throttl|rate limit|temporarily locked/i.test(rawMessage);

      if (isThrottled) {
        const waitSeconds = parseThrottleSeconds(err);
        setLockoutSeconds(waitSeconds);
        const throttleMsg =
          getSafeAuthErrorMessage(err) ||
          `Too many login attempts. Please wait ${waitSeconds}s before trying again.`;
        setErrorMessage(throttleMsg);
        showToast(throttleMsg, 'error');
      } else {
        const safeMsg = getSafeAuthErrorMessage(err);
        setErrorMessage(safeMsg);
        showToast(safeMsg, 'error');
      }

      // If login fails, force them to re-verify for security against brute force
      setVerificationState('idle');
      setCaptchaInput('');
      setCaptchaNum1(Math.floor(Math.random() * 10) + 1);
      setCaptchaNum2(Math.floor(Math.random() * 10) + 1);
    } finally {
      setIsLoading(false);
    }
  };

  return (
    <>
    <form onSubmit={handleLogin} className="flex flex-col gap-6 w-full max-w-md mx-auto relative z-10">
      <div className="flex flex-col text-center mb-4">
        <h2 className="font-playfair text-3xl font-bold text-gray-900 mb-2">Admin Portal</h2>
        <p className="text-gray-500 font-inter text-sm">Sign in to manage library content</p>
      </div>

      <div className="flex flex-col gap-4">
        <div className="relative group">
          <input
            type="text"
            id="username"
            name="username"
            autoComplete="username"
            maxLength={150}
            value={username}
            onChange={(e) => setUsername(e.target.value)}
            className="w-full px-4 pt-6 pb-2 border border-gray-300 rounded-xl bg-gray-50 text-gray-900 focus:outline-none focus:ring-2 focus:ring-navy focus:border-transparent transition-all peer"
            placeholder=" "
            required
          />
          <label
            htmlFor="username"
            className="absolute left-4 top-4 text-gray-500 text-sm transition-all peer-placeholder-shown:text-base peer-placeholder-shown:top-4 peer-focus:top-1.5 peer-focus:text-xs peer-focus:text-navy peer-[:not(:placeholder-shown)]:top-1.5 peer-[:not(:placeholder-shown)]:text-xs font-inter cursor-text"
          >
            Username
          </label>
        </div>

        <div className="relative group">
          <input
            type={showPassword ? "text" : "password"}
            id="password"
            name="password"
            autoComplete="current-password"
            maxLength={128}
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            className="w-full px-4 pt-6 pb-2 pr-12 border border-gray-300 rounded-xl bg-gray-50 text-gray-900 focus:outline-none focus:ring-2 focus:ring-navy focus:border-transparent transition-all peer"
            placeholder=" "
            required
          />
          <label
            htmlFor="password"
            className="absolute left-4 top-4 text-gray-500 text-sm transition-all peer-placeholder-shown:text-base peer-placeholder-shown:top-4 peer-focus:top-1.5 peer-focus:text-xs peer-focus:text-navy peer-[:not(:placeholder-shown)]:top-1.5 peer-[:not(:placeholder-shown)]:text-xs font-inter cursor-text"
          >
            Password
          </label>
          <button
            type="button"
            onClick={() => setShowPassword(!showPassword)}
            className="absolute right-4 top-1/2 -translate-y-1/2 text-gray-400 hover:text-gray-600 cursor-pointer"
            aria-label="Toggle password visibility"
          >
            {showPassword ? (
              <svg xmlns="http://www.w3.org/2000/svg" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M9.88 9.88a3 3 0 1 0 4.24 4.24"/><path d="M10.73 5.08A10.43 10.43 0 0 1 12 5c7 0 10 7 10 7a13.16 13.16 0 0 1-1.67 2.68"/><path d="M6.61 6.61A13.526 13.526 0 0 0 2 12s3 7 10 7a9.74 9.74 0 0 0 5.39-1.61"/><line x1="2" x2="22" y1="2" y2="22"/></svg>
            ) : (
              <svg xmlns="http://www.w3.org/2000/svg" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M2 12s3-7 10-7 10 7 10 7-3 7-10 7-10-7-10-7Z"/><circle cx="12" cy="12" r="3"/></svg>
            )}
          </button>
        </div>
      </div>

      {/* Math Captcha Verification */}
      <div className={`p-4 bg-gray-50 border rounded-xl flex flex-col gap-3 shadow-sm transition-all duration-300 ${verificationState === 'verified' ? 'border-green-300 bg-green-50/30' : 'border-gray-200'}`}>
        <div 
          className={`flex items-center justify-between select-none ${verificationState === 'idle' ? 'cursor-pointer hover:opacity-80' : ''}`} 
          onClick={handleVerifyClick}
        >
          <div className="flex items-center gap-3">
            {verificationState === 'idle' && (
              <div className="w-6 h-6 border-2 border-gray-300 bg-white rounded flex items-center justify-center transition-colors"></div>
            )}
            {verificationState === 'solving' && (
              <Loader2 className="w-6 h-6 text-navy animate-spin" />
            )}
            {verificationState === 'verified' && (
              <CheckCircle className="w-6 h-6 text-green-500 animate-in zoom-in" />
            )}
            <span className={`text-sm font-medium ${verificationState === 'verified' ? 'text-green-700' : 'text-gray-700'}`}>
              {verificationState === 'idle' ? 'Verify you are human' : verificationState === 'solving' ? 'Please solve the math check' : 'Verification complete'}
            </span>
          </div>
          <div className="flex flex-col items-center justify-center">
            <ShieldCheck className={`w-5 h-5 ${verificationState === 'verified' ? 'text-green-500' : 'text-navy'}`} />
            <span className={`text-[9px] mt-1 uppercase tracking-wider font-semibold ${verificationState === 'verified' ? 'text-green-500' : 'text-navy'}`}>Human Check</span>
          </div>
        </div>
        
        {verificationState === 'solving' && (
          <div className="flex items-center gap-3 mt-2 animate-in fade-in slide-in-from-top-2">
            <div className="px-3 py-2 bg-white border border-gray-300 rounded-lg text-lg font-mono font-bold text-gray-800 tracking-widest select-none">
              {captchaNum1} + {captchaNum2} =
            </div>
            <input
              type="number"
              inputMode="numeric"
              autoComplete="off"
              aria-label="Human verification answer"
              value={captchaInput}
              onChange={(e) => setCaptchaInput(e.target.value)}
              className={`w-20 px-3 py-2 border rounded-lg text-lg font-mono text-center focus:outline-none focus:ring-2 focus:border-transparent transition-all ${
                captchaInput === (captchaNum1 + captchaNum2).toString() 
                  ? 'border-green-500 bg-green-50 text-green-700 focus:ring-green-500' 
                  : captchaInput.length > 0 
                    ? 'border-red-400 bg-red-50 text-red-700 focus:ring-red-500'
                    : 'border-gray-300 bg-white text-gray-900 focus:ring-navy'
              }`}
              placeholder="?"
              required
              autoFocus
            />
          </div>
        )}
      </div>

      <div className="flex justify-between items-center -mt-3 px-1">
        <label className="flex items-center gap-2 cursor-pointer group">
          <div className="relative flex items-center justify-center w-5 h-5">
            <input 
              type="checkbox" 
              checked={rememberMe}
              onChange={(e) => setRememberMe(e.target.checked)}
              className="peer appearance-none w-5 h-5 border-2 border-gray-300 rounded-md checked:bg-navy checked:border-navy transition-all"
            />
            <CheckCircle className="absolute text-white w-3.5 h-3.5 opacity-0 peer-checked:opacity-100 transition-opacity pointer-events-none" strokeWidth={3} />
          </div>
          <span className="text-sm font-medium text-gray-600 group-hover:text-gray-900 transition-colors">Remember username</span>
        </label>
        
        <button
          type="button"
          onClick={() => setIsForgotModalOpen(true)}
          className="text-sm font-medium text-navy hover:text-navy-dark transition-colors"
        >
          Forgot Password?
        </button>
      </div>

      {(errorMessage || lockoutSeconds > 0) && (
        <div
          role="alert"
          className="flex items-start gap-2.5 p-3 rounded-xl border border-red-200 bg-red-50 text-red-700 text-xs font-medium"
        >
          <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5 text-red-600" />
          <div className="flex flex-col gap-0.5">
            <span>{errorMessage || 'Too many login attempts. Please wait before trying again.'}</span>
            {lockoutSeconds > 0 && (
              <span className="font-semibold">Retry available in {lockoutSeconds}s.</span>
            )}
          </div>
        </div>
      )}

      <button
        type="submit"
        disabled={!isHuman || isLoading || lockoutSeconds > 0}
        className="w-full mt-2 py-3.5 rounded-xl bg-navy hover:bg-navy-dark text-white font-inter font-semibold transition-all shadow-md shadow-navy/20 disabled:opacity-50 disabled:cursor-not-allowed flex items-center justify-center gap-2"
      >
        {isLoading ? (
          <>
            <Loader2 className="w-5 h-5 animate-spin" />
            Authenticating...
          </>
        ) : lockoutSeconds > 0 ? (
          `Locked (${lockoutSeconds}s)`
        ) : (
          'Sign In to Dashboard'
        )}
      </button>

      <div className="mt-4 text-center">
        <a href="/" className="text-sm text-gray-500 hover:text-navy transition-colors font-medium">
          &larr; Return to public website
        </a>
      </div>
    </form>
    
    <ForgotPasswordModal 
      isOpen={isForgotModalOpen} 
      onClose={() => setIsForgotModalOpen(false)} 
    />
    </>
  );
}
