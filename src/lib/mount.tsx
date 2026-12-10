import { StrictMode, type ReactNode } from 'react';
import { createRoot } from 'react-dom/client';

import '@/assets/tailwind.css';

/** Mounts a React tree into #root of an extension page. */
export function mount(node: ReactNode): void {
  const el = document.getElementById('root');
  if (!el) throw new Error('#root not found');
  createRoot(el).render(<StrictMode>{node}</StrictMode>);
}
