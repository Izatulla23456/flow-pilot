import {
  Braces, ClipboardList, Clock, Filter, GitBranch, Globe, Layers, Merge, Pencil, Play, Route, Send, Sparkles, Split, Timer, Webhook, Box, type LucideProps
} from 'lucide-react';
import type { ComponentType } from 'react';

const MAP: Record<string, ComponentType<LucideProps>> = {
  Braces, ClipboardList, Clock, Filter, GitBranch, Globe, Layers, Merge, Pencil, Play, Route, Send, Sparkles, Split, Timer, Webhook
};

export function NodeIcon({ name, size = 18 }: { name: string; size?: number }) {
  const C = MAP[name] || Box;
  return <C size={size} strokeWidth={1.9} />;
}

export const CATEGORY_COLOR = { trigger: '#b7791f', logic: '#6b4fd1', data: '#2b7a9e', action: '#1f8a5b' } as const;
