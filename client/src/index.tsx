/* eslint-disable @typescript-eslint/no-explicit-any */
 
/* eslint-disable react-hooks/exhaustive-deps */

/**
 * Packrat Client
 *
 * This is the root component of the client where we mount apollo, theme provider and
 * router.
 */
import { ApolloProvider } from '@apollo/client';
import { ThemeProvider, Box } from '@material-ui/core';
import React, { useCallback, useEffect, useState } from 'react';
import { Helmet } from 'react-helmet';
import { BrowserRouter as Router, Routes, Route, Navigate, useLocation } from 'react-router-dom';
import { Slide, toast, ToastContainer, ToastContent, ToastOptions, Id } from 'react-toastify';
import 'react-toastify/dist/ReactToastify.css';
import { EnvBanner, ErrorBoundary, Loader, ServiceStatusBanner } from './components';
import { ROUTES } from './constants';
import './global/root.css';
import { apolloClient } from './graphql';
import { Home, Login } from './pages';
import * as serviceWorker from './serviceWorker';
import { useUserStore, useVocabularyStore, useLicenseStore, useUsersStore, useObjectMetadataStore, useControlStore, useServiceStatusStore } from './store';
import theme from './theme';
import { eVocabularySetID } from '@dpo-packrat/common';
import { createRoot } from 'react-dom/client';
import { AliveScope } from 'react-activation';
import Header from './components/shared/Header';
import SidePanel from './pages/Home/components/SidePanel';
import { makeStyles } from '@material-ui/core/styles';

// Error toasts stay on screen until the user dismisses them; success/info/warn keep the container's
// autoClose timeout. Patch the shared toast singleton once here so every call site inherits this
// without change. A per-call autoClose still overrides the default.
const showError: (content: ToastContent, options?: ToastOptions) => Id = toast.error.bind(toast);
toast.error = ((content: ToastContent, options?: ToastOptions): Id =>
    showError(content, { autoClose: false, ...options })) as typeof toast.error;

const useStyles = makeStyles(() => ({
    container: {
        display: 'flex',
        flexDirection: 'column',
        height: '100%',
        minHeight: 0,
        minWidth: '100%'
    },
    content: {
        display: 'flex',
        flex: 1,
        minHeight: 0,
        overflow: 'hidden'
    },
    scrollRegion: {
        display: 'flex',
        flexDirection: 'column',
        flex: 1,
        minHeight: 0,
        overflow: 'auto'
    },
    noticeSlot: {
        // Mount point for page-level content notices; pinned to the top of the
        // scroll region while the content beneath it scrolls.
        position: 'sticky',
        top: 0,
        zIndex: 1
    }
}));

function AppRouter(): React.ReactElement {
    const [loading, setLoading] = useState(true);
    const initialize = useUserStore(state => state.initialize);
    const [updateVocabularyEntries, getEntries] = useVocabularyStore(state => [state.updateVocabularyEntries, state.getEntries]);
    const updateLicenseEntries = useLicenseStore(state => state.updateLicenseEntries);
    const updateUsersEntries = useUsersStore(state => state.updateUsersEntries);
    const initializeMdmEntries = useObjectMetadataStore(state => state.initializeMdmEntries);
    const classes = useStyles();
    const [sideBarExpanded, toggleSidebar, initializeSidebarPosition] = useControlStore(state => [state.sideBarExpanded, state.toggleSidebar, state.initializeSidebarPosition]);
    const onToggle = (): void => toggleSidebar(!sideBarExpanded);
    const startPolling = useServiceStatusStore(state => state.startPolling);
    const stopPolling = useServiceStatusStore(state => state.stopPolling);

    useEffect(() => {
        initializeSidebarPosition();
    }, [initializeSidebarPosition]);
    const initializeUser = useCallback(async () => {
        try {
            await initialize();
            await updateVocabularyEntries();
            await updateLicenseEntries();
            // the user list requires a signed-in session; a fresh login loads it instead
            if (useUserStore.getState().user)
                await updateUsersEntries();
            await initializeMdmEntries(getEntries(eVocabularySetID.eEdanMDMFields).map(entry => entry.Term));
            startPolling();
            setLoading(false);
        } catch {
            toast.error('Cannot connect to the server, please try again later');
        }
    }, [initialize, updateVocabularyEntries, updateLicenseEntries, updateUsersEntries, initializeMdmEntries, getEntries, startPolling]);

    useEffect(() => {
        initializeUser();
        return () => stopPolling();
    }, [initializeUser, stopPolling]);

    let content: React.ReactNode = <Loader size={40} />;

    const homeLayout = (
        <RequireAuth redirectTo={ROUTES.LOGIN}>
            <AliveScope>
                <Box className={classes.container}>
                    <ServiceStatusBanner />
                    <Header />
                    <Box className={classes.content}>
                        <SidePanel isExpanded={sideBarExpanded} onToggle={onToggle} />
                        <Box className={classes.scrollRegion}>
                            <Box className={classes.noticeSlot} />
                            <Home />
                        </Box>
                    </Box>
                </Box>
            </AliveScope>
        </RequireAuth>
    );

    if (!loading) {
        content = (
            <ErrorBoundary>
                <Routes>
                    <Route path={ROUTES.LOGIN} element={<RedirectAuth redirectTo={ROUTES.HOME}><Login /></RedirectAuth>} />
                    <Route path='*' element={homeLayout}>
                    </Route>
                </Routes>
            </ErrorBoundary>
        );
    }

    return <Router>{content}</Router>;
}

function App(): React.ReactElement {
    return (
        <ApolloProvider client={apolloClient}>
            <ThemeProvider theme={theme}>
                <Helmet>
                    <title>Packrat</title>
                </Helmet>
                <AppRouter />
                <ToastContainer
                    transition={Slide}
                    position='bottom-right'
                    autoClose={5000}
                    closeOnClick
                    pauseOnFocusLoss
                    draggable
                    pauseOnHover
                />
                <EnvBanner renderFor={['development']} />
            </ThemeProvider>
        </ApolloProvider>
    );
}

interface ReRouteProps {
    children: any;
    redirectTo: string;
}

function RequireAuth({ children, redirectTo }: ReRouteProps) {
    const [user] = useUserStore(state => [state.user]);
    const { setRedirectPath } = useUserStore();
    const location = useLocation();

    useEffect(() => {
        setRedirectPath(location.pathname);
    }, [user, setRedirectPath]);

    return user ? children : <Navigate to={redirectTo} />;
}

function RedirectAuth({ children, redirectTo }: ReRouteProps) {
    const [user] = useUserStore(state => [state.user]);
    return user ? <Navigate to={redirectTo} /> : children;
}

serviceWorker.unregister();
const container = document.getElementById('root');
const root = createRoot(container!); // ! is typescript-specific. See https://reactjs.org/blog/2022/03/08/react-18-upgrade-guide.html#updates-to-client-rendering-apis
root.render(<App />);
