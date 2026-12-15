import React, { useEffect } from 'react';
import { Toaster } from 'react-hot-toast';
import { AnimatePresence, motion } from 'framer-motion';
import { useLocation, useNavigationType } from 'react-router-dom';
import Navbar from './components/Navbar';
import Footer from './components/Footer';
import AppRoutes from './routes';
import ErrorBoundary from './components/ErrorBoundary';
import OfflineWarning from './components/common/OfflineWarning';
import AppBanner from './components/AppBanner';
import PendingTransfersNotification from './components/tickets/PendingTransfersNotification';
import ReferralQueryCapture from './components/referral/ReferralQueryCapture';
import { useEvents } from './context/EventContext';
import { imageCacheWarmer } from './utils/imageCacheWarmer';
import { trackPageView } from './lib/metaPixel';
import { trackRoutePageview } from './lib/pageAnalytics';
import { updateCheckoutReplay } from './lib/checkoutReplay';

function PageTransition({ children }: { children: React.ReactNode }) {
  const location = useLocation();
  return (
    <AnimatePresence mode="wait" initial={false}>
      <motion.div
        key={location.pathname}
        className="min-w-0"
        initial={{ opacity: 0 }}
        animate={{ opacity: 1 }}
        exit={{ opacity: 0 }}
        transition={{ duration: 0.22, ease: [0.22, 1, 0.36, 1] }}
      >
        {children}
      </motion.div>
    </AnimatePresence>
  );
}

function MetaPixel() {
  const { pathname } = useLocation();
  useEffect(() => {
    trackPageView(pathname);
  }, [pathname]);
  return null;
}

/** PostHog $pageview on first load and on every route change (no UI). */
function PostHogPageViews() {
  const { pathname } = useLocation();
  const navigationType = useNavigationType();
  useEffect(() => {
    trackRoutePageview(pathname, navigationType);
  }, [pathname, navigationType]);
  return null;
}

/** PostHog session replay only while on checkout / payment / claim pages (no UI). */
function PostHogCheckoutReplay() {
  const { pathname } = useLocation();
  useEffect(() => {
    updateCheckoutReplay(pathname);
  }, [pathname]);
  return null;
}

function App() {
  const { featuredEvents } = useEvents();
  const { pathname } = useLocation();
  const bareAuth = pathname === '/login';
  const focusedCheckout = /^\/(checkout|payment)(\/|$)/.test(pathname);
  const openInAppPage = /^\/(e|event|events|ref)\/[^/]+$/.test(pathname);

  // Warm image cache when app loads
  useEffect(() => {
    // Wait a bit for initial page load, then start warming cache
    const timer = setTimeout(() => {
      if (featuredEvents && featuredEvents.length > 0) {
        imageCacheWarmer.warmCache({
          featuredEvents: featuredEvents.map(event => ({
            image_url: event.image_url,
            title: event.title
          }))
        });
      }
    }, 1500); // Wait 1.5s after app loads

    return () => clearTimeout(timer);
  }, [featuredEvents]);

  return (
    <ErrorBoundary>
      <div className="flex min-h-screen min-w-0 flex-col bg-paper">
        <MetaPixel />
        <PostHogPageViews />
        <PostHogCheckoutReplay />
        <ReferralQueryCapture />
        {!bareAuth && !focusedCheckout && !openInAppPage && <AppBanner />}
        {!bareAuth && !focusedCheckout && <Navbar />}
        <main className="min-w-0 flex-grow">
          <PageTransition>
            <AppRoutes />
          </PageTransition>
        </main>
        {!bareAuth && !focusedCheckout && <Footer />}
        <Toaster position="top-right" />
        <OfflineWarning />
        <PendingTransfersNotification />
      </div>
    </ErrorBoundary>
  );
}

export default App;