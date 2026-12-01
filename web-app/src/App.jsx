import { Toaster } from "sonner"
import { QueryClientProvider } from '@tanstack/react-query'
import { queryClientInstance } from '@/lib/query-client'
import NavigationTracker from '@/lib/NavigationTracker'
import ErrorBoundary from '@/lib/ErrorBoundary'
import { pagesConfig } from './pages.config'
import { Suspense, lazy, useEffect } from 'react';
import { BrowserRouter as Router, Route, Routes, useLocation, useNavigate } from 'react-router-dom';
import PageNotFound from './lib/PageNotFound';
import { AuthProvider } from '@/lib/AuthContext';
import { Analytics } from '@vercel/analytics/react';
import { PAGE_META } from '@/lib/seo/site';

const { Pages, Layout, mainPage } = pagesConfig;
const SuburbSales = lazy(() => import('./pages/SuburbSales'));
const AppPaymentDone = lazy(() => import('./pages/AppPaymentDone'));
const mainPageKey = mainPage ?? Object.keys(Pages)[0];
const MainPage = mainPageKey ? Pages[mainPageKey] : <></>;

const Spinner = () => (
  <div className="fixed inset-0 flex items-center justify-center" role="status" aria-label="Loading">
    <div className="w-8 h-8 border-4 border-slate-200 border-t-slate-800 rounded-full animate-spin"></div>
  </div>
);
// While a page's code downloads, the header and footer are already showing.
const PageSpinner = () => (
  <div className="flex justify-center py-24" role="status" aria-label="Loading">
    <div className="w-8 h-8 border-4 border-slate-200 border-t-slate-800 rounded-full animate-spin"></div>
  </div>
);

const LayoutWrapper = ({ children, currentPageName }) => {
  const page = <Suspense fallback={<PageSpinner />}>{children}</Suspense>;
  return Layout ? <Layout currentPageName={currentPageName}>{page}</Layout> : page;
};

// Pages draw straight away, without waiting for Firebase to say who is signed in. Pages that
// need a signed-in user wait for that themselves (firebase.auth.isAuthenticated() and me() both
// wait for Firebase to restore the session), and the header leaves out its Log in / Log out
// button until it knows (Layout.jsx). Waiting here used to hide every page behind a spinner.
const AuthenticatedApp = () => {
  // Pages other than Home are loaded on first visit (pages.config.js).
  return (
    <Suspense fallback={<Spinner />}>
      <Routes>
        <Route path="/" element={
          <LayoutWrapper currentPageName={mainPageKey}>
            <MainPage />
          </LayoutWrapper>
        } />
        {Object.entries(Pages).map(([path, Page]) => (
          <Route
            key={path}
            path={`/${path}`}
            element={
              <LayoutWrapper currentPageName={path}>
                <Page />
              </LayoutWrapper>
            }
          />
        ))}
        {/* A sale's own page, /sale/coburg-vic/<id>, and a suburb's, /garage-sales/vic/coburg. */}
        <Route path="/sale/:place/:id" element={
          <LayoutWrapper currentPageName="ListingDetails">
            <Pages.ListingDetails />
          </LayoutWrapper>
        } />
        <Route path="/garage-sales/:state/:suburb" element={
          <LayoutWrapper currentPageName="SuburbSales">
            <SuburbSales />
          </LayoutWrapper>
        } />
        {/* The checkout's return page for payments started in the iPhone app. No header: it shows in a
            Safari sheet over the app. */}
        <Route path={PAGE_META.AppPaymentDone.path} element={<AppPaymentDone />} />
        <Route path="*" element={<PageNotFound />} />
      </Routes>
    </Suspense>
  );
};


// Stripe Connect sends sellers back to the registered site address (the home page) with
// ?code&state, or ?error. The Profile page completes the link, so forward them there.
function StripeOAuthReturn() {
  const location = useLocation();
  const navigate = useNavigate();
  useEffect(() => {
    const params = new URLSearchParams(location.search);
    if (location.pathname === '/' && params.get('state') && (params.get('code') || params.get('error'))) {
      navigate('/Profile' + location.search, { replace: true });
    } else if (location.pathname === '/' && params.get('page') === 'ListingDetails' && params.get('id')) {
      // QR codes on posters printed before Nov 2026 point at /?page=ListingDetails&id=…
      navigate(`/ListingDetails?id=${encodeURIComponent(params.get('id'))}`, { replace: true });
    }
  }, [location, navigate]);
  return null;
}

function App() {
  return (
    <ErrorBoundary>
      <Router>
        <AuthProvider>
          <QueryClientProvider client={queryClientInstance}>
            <NavigationTracker />
            <StripeOAuthReturn />
            <AuthenticatedApp />
            <Toaster richColors closeButton position="top-center" />
            <Analytics />
          </QueryClientProvider>
        </AuthProvider>
      </Router>
    </ErrorBoundary>
  )
}

export default App