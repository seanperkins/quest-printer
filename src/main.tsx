import { StrictMode, useEffect, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { registerSW } from 'virtual:pwa-register';
import { App } from './App';
import './styles/theme.css';

function Root() {
  const [updateAvailable, setUpdateAvailable] = useState(false);
  const updateSwRef = useRef<((reloadPage?: boolean) => Promise<void>) | null>(null);

  useEffect(() => {
    if (!import.meta.env.PROD) return;
    // Non-disruptive prompt mode: never auto-reloads mid-party and drops Web Bluetooth.
    updateSwRef.current = registerSW({
      immediate: false,
      onNeedRefresh() {
        setUpdateAvailable(true);
      },
    });
  }, []);

  function handleCheckUpdate() {
    if (updateAvailable && updateSwRef.current) {
      void updateSwRef.current(true);
    } else if ('serviceWorker' in navigator) {
      void navigator.serviceWorker.getRegistration().then((reg) => reg?.update());
    }
  }

  return <App updateAvailable={updateAvailable} onCheckAppUpdate={handleCheckUpdate} />;
}

const container = document.getElementById('root');
if (container) {
  createRoot(container).render(
    <StrictMode>
      <Root />
    </StrictMode>,
  );
}
