import { useEffect, useMemo, useState } from 'react';
import { BlePeriPageTransport, PeriPageClient } from './printer';
import { HostPage } from './routes/HostPage';
import { KioskPage } from './routes/KioskPage';
import { createPartyStore, type PartyStore } from './sync';

interface AppProps {
  updateAvailable?: boolean;
  onCheckAppUpdate?: () => void;
}

export function App({ updateAvailable = false, onCheckAppUpdate }: AppProps) {
  const [store, setStore] = useState<PartyStore | null>(null);
  const printerClient = useMemo(() => new PeriPageClient(new BlePeriPageTransport()), []);
  const pathname = typeof window !== 'undefined' ? window.location.pathname : '/';
  const isHostRoute = pathname === '/host' || pathname.startsWith('/host/');

  useEffect(() => {
    let mounted = true;
    void createPartyStore().then((created) => {
      if (mounted) setStore(created);
    });
    return () => {
      mounted = false;
    };
  }, []);

  if (!store) {
    return (
      <main className="kiosk-shell">
        <section className="kiosk-center">
          <span className="kiosk-stamp">INITIALIZING</span>
          <p className="kiosk-subtitle">LOADING CLASSIFIED DISPATCH TERMINAL...</p>
        </section>
      </main>
    );
  }

  if (isHostRoute) {
    return <HostPage store={store} />;
  }

  return (
    <KioskPage
      store={store}
      printerClient={printerClient}
      updateAvailable={updateAvailable}
      onCheckAppUpdate={onCheckAppUpdate}
    />
  );
}
