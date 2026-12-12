import { lazy, Suspense } from 'react';
import { useWalletState } from './state';
const WalletPanel = lazy(() => import('./WalletPanel'));
export function WalletHost() {
  const wallet = useWalletState();
  if (!wallet.loaded) return null;
  return (
    <Suspense
      fallback={
        <div className="wallet-loading" role="status">
          Loading wallet…
        </div>
      }
    >
      <WalletPanel />
    </Suspense>
  );
}
