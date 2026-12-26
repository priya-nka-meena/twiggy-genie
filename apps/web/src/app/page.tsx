'use client';

import { AuthProvider, useAuth } from '../lib/auth';
import { AuthScreen } from '../components/AuthScreen';
import { ChatApp } from '../components/ChatApp';

function Gate() {
  const { ready, token } = useAuth();
  if (!ready) {
    return (
      <main className="flex min-h-screen items-center justify-center bg-zinc-50 text-sm text-zinc-500 dark:bg-zinc-950 dark:text-zinc-400">
        Loading Twiggy Genie…
      </main>
    );
  }
  if (!token) {
    return <AuthScreen />;
  }
  return <ChatApp />;
}

export default function Home() {
  return (
    <AuthProvider>
      <Gate />
    </AuthProvider>
  );
}
