import type { Metadata } from 'next';
import { Suspense } from 'react';
import { NewChat } from '@/components/chat/chat-view';

export const metadata: Metadata = { title: 'New chat' };

export default function NewChatPage() {
  return (
    <Suspense>
      <NewChat />
    </Suspense>
  );
}
