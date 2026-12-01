import React, { useState, useEffect, useCallback, useRef } from 'react';
import { Outlet, useLocation, Navigate, useNavigate } from 'react-router';
import { AdminSidebar } from '@/src/Features/Admin/components/AdminSidebar';
import { AdminTopbar } from '@/src/Features/Admin/components/AdminTopbar';
import '@/src/LayoutStyles/admin.css';
import { ToastProvider } from '@/src/Hooks/useToast';
import { GlobalUploadSyncBridge } from '@/src/Components/Shared/GlobalUploadSyncBridge';
import { userApi, User } from '@/src/Endpoints/userApi';
import { ensureCsrfToken } from '@/src/Libs/apiClient';
import { Loader2 } from 'lucide-react';
import { PageTransition } from '@/src/Components/Shared/PageTransition';
import { useGlobalAutoRefresh } from '@/src/Hooks/useGlobalAutoRefresh';
import { clearAllAdminCaches } from '@/src/Libs/statePersistence';
import { prefetchRoute } from '@/src/Libs/routePrefetch';

/** Map route paths to human-readable page titles */
const PAGE_TITLES: Record<string, string> = {
  '/admin': 'Dashboard Overview',
  '/admin/books': 'Newly Acquired Books',
  '/admin/batch-history': 'Batch History',
  '/admin/sections': 'Library Sections',
  '/admin/content': 'Content Manager',
  '/admin/eresources': 'E-Resources',
  '/admin/email': 'Email & Reservations',
  '/admin/users': 'User Management',
  '/admin/analytics': 'Analytics',
  '/admin/reports': 'Document Reports',
  '/admin/settings': 'Settings',
  '/admin/recycle-bin': 'Recycle Bin',
};

const useAuth = (initialPath: string) => {
  const [isAuthenticated, setIsAuthenticated] = useState<boolean | null>(null);
  const [user, setUser] = useState<User | null>(null);

  useEffect(() => {
    // Load the active admin route chunk in parallel with session verification
    prefetchRoute(initialPath);

    const checkAuth = async () => {
      // Retry transient 5xx/network hiccups briefly, but fail fast on explicit 401/403
      for (let attempt = 0; attempt < 2; attempt++) {
        try {
          const currentUser = await userApi.me();
          setUser(currentUser);
          setIsAuthenticated(true);
          return; // success — stop retrying
        } catch (err: unknown) {
          const status = (err as { status?: number })?.status;
          if (status === 401 || status === 403) {
            break;
          }
          if (attempt < 1) {
            await new Promise(resolve => setTimeout(resolve, 350));
          }
        }
      }
      setIsAuthenticated(false);
    };
    checkAuth();
  }, [initialPath]);

  return { isAuthenticated, user, setUser };
};

const useInactivityTimer = (timeoutMs: number, onTimeout: () => void) => {
  const timerRef = useRef<NodeJS.Timeout | null>(null);
  const lastActivityRef = useRef<number>(Date.now());
  const hasTriggeredRef = useRef<boolean>(false);

  const checkActivity = useCallback(() => {
    if (hasTriggeredRef.current) return;
    const storedLastActivity = localStorage.getItem('admin_last_activity');
    const lastActivity = storedLastActivity ? parseInt(storedLastActivity, 10) : lastActivityRef.current;
    
    if (Date.now() - lastActivity >= timeoutMs) {
      hasTriggeredRef.current = true;
      if (timerRef.current) clearInterval(timerRef.current);
      onTimeout();
    }
  }, [timeoutMs, onTimeout]);

  const updateActivity = useCallback((force = false) => {
    const now = Date.now();
    // Throttle localStorage writes to once every 2 seconds to avoid performance issues
    if (force || now - lastActivityRef.current > 2000) {
      lastActivityRef.current = now;
      localStorage.setItem('admin_last_activity', now.toString());
    }
  }, []);

  useEffect(() => {
    const events = ['mousemove', 'keydown', 'scroll', 'click', 'touchstart'];
    
    // Initial setup - force-initialize localStorage immediately on mount
    updateActivity(true);
    timerRef.current = setInterval(checkActivity, 5000); // Check every 5 seconds

    const handleUserActivity = () => updateActivity(false);

    // Attach listeners
    events.forEach(event => document.addEventListener(event, handleUserActivity, { passive: true }));
    
    return () => {
      if (timerRef.current) clearInterval(timerRef.current);
      events.forEach(event => document.removeEventListener(event, handleUserActivity));
    };
  }, [updateActivity, checkActivity]);
};

export interface AdminOutletContext {
  user: User | null;
  setUser: React.Dispatch<React.SetStateAction<User | null>>;
}

export default function AdminLayout() {
  const [sidebarCollapsed, setSidebarCollapsed] = useState(false);
  const [mobileOpen, setMobileOpen] = useState(false);
  const isLoggingOutRef = useRef<boolean>(false);
  const location = useLocation();
  const navigate = useNavigate();
  const initialPathRef = useRef(location.pathname);
  const { isAuthenticated, user, setUser } = useAuth(initialPathRef.current);

  const pageTitle = PAGE_TITLES[location.pathname] ?? 'Admin Panel';

  // Monitor server connection: if server drops and reconnects, force reload. (Ignores normal CMS updates)
  useGlobalAutoRefresh(15000, false);

  // Disable browser native scroll jump so module-level useScrollRestoration controls exact Y & anchor resume
  useEffect(() => {
    if (typeof window !== 'undefined' && 'scrollRestoration' in window.history) {
      window.history.scrollRestoration = 'manual';
    }
  }, []);

  const handleAutoLogout = useCallback(async () => {
    if (isLoggingOutRef.current) return;
    isLoggingOutRef.current = true;
    localStorage.removeItem('admin_last_activity');
    clearAllAdminCaches();
    try {
      await ensureCsrfToken();
      await userApi.logout();
    } catch (e) {
      console.warn("Auto-logout error:", e);
    }
    // Reload to fully clear all memory state
    window.location.href = '/admin/login?timeout=1';
  }, []);

  // 10 minutes = 600000 ms
  useInactivityTimer(600000, handleAutoLogout);

  const handleToggleSidebar = useCallback(() => {
    // Under 1024px (lg breakpoint), toggle the mobile overlay; on desktop, collapse/expand
    if (window.innerWidth < 1024) {
      setMobileOpen((prev) => !prev);
    } else {
      setSidebarCollapsed((prev) => !prev);
    }
  }, []);

  const handleCloseMobile = useCallback(() => {
    setMobileOpen(false);
  }, []);

  // Heartbeat to keep account online
  useEffect(() => {
    if (isAuthenticated) {
      if (!isLoggingOutRef.current) {
        userApi.heartbeat(); // Initial ping
      }
      const interval = setInterval(() => {
        if (isLoggingOutRef.current) return;

        const storedLastActivity = localStorage.getItem('admin_last_activity');
        const lastActivity = storedLastActivity ? parseInt(storedLastActivity, 10) : Date.now();

        if (document.visibilityState === 'visible' && Date.now() - lastActivity < 600000) {
          userApi.heartbeat();
        }
      }, 30000);
      return () => clearInterval(interval);
    }
  }, [isAuthenticated]);

  // Wait for auth check
  if (isAuthenticated === null) {
    return (
      <div className="min-h-screen flex flex-col items-center justify-center bg-gray-50">
        <Loader2 className="w-10 h-10 animate-spin text-navy mb-4" />
        <p className="text-gray-500 font-inter">Verifying session...</p>
      </div>
    );
  }

  // Redirect to login if not authenticated
  if (isAuthenticated === false) {
    return <Navigate to="/admin/login" replace state={{ from: location }} />;
  }

  return (
    <ToastProvider>
      <GlobalUploadSyncBridge />
      <div className="admin-layout relative min-h-screen">
        {/* Background mesh gradient is handled in admin.css via .admin-layout */}

        <AdminSidebar
          collapsed={sidebarCollapsed}
          mobileOpen={mobileOpen}
          onCloseMobile={handleCloseMobile}
        />
        <div className={`admin-main ${sidebarCollapsed ? 'sidebar-collapsed' : ''}`}>
          <AdminTopbar
            pageTitle={pageTitle}
            onToggleSidebar={handleToggleSidebar}
            user={user}
            onUserUpdate={(updatedUser) => setUser(updatedUser)}
          />
          <div className="admin-content bg-transparent">
            <div className="bg-white/95 rounded-3xl shadow-lg border border-gray-200/60 p-4 sm:p-6 md:p-8 min-h-[calc(100vh-120px)] backdrop-blur-sm overflow-x-hidden">
              <PageTransition>
                <Outlet context={{ user, setUser } satisfies AdminOutletContext} />
              </PageTransition>
            </div>
          </div>
        </div>
      </div>
    </ToastProvider>
  );
}
