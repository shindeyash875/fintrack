import React from 'react';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { AIChatAdvisorModal } from '../components/ai/AIChatAdvisorModal';
import { aiApi } from '../api/endpoints/ai';
import { useAuthStore } from '../store/useAuthStore';
import { useUIStore } from '../store/useUIStore';

vi.mock('../api/endpoints/ai', () => ({ aiApi: {
  getChatHistory: vi.fn(), clearChatHistory: vi.fn(), chat: vi.fn(),
} }));
vi.mock('recharts', async () => ({ ...await vi.importActual('recharts'), ResponsiveContainer: () => null }));

const saved = [{ id: 'turn', question: 'Remember my bicycle goal', response: {
  reply: 'Your bicycle goal is saved [1]', generation_mode: 'ai', suggested_actions: [],
  referenced_metrics: { total_spent_current_month: 1234 },
  sources: [{ id: 'memory:1', title: 'Earlier goal', excerpt: 'Saving for a bicycle' }],
} }];

beforeEach(() => {
  vi.clearAllMocks();
  Element.prototype.scrollIntoView = vi.fn();
  useAuthStore.setState({ user: { id: 'alice' } });
  useUIStore.setState({ isGlobalAIChatOpen: true });
  aiApi.getChatHistory.mockResolvedValue({ data: saved });
});

describe('Advisor RAG memory', () => {
  it('restores persisted conversation and exposes sources', async () => {
    render(<AIChatAdvisorModal />);
    expect(await screen.findByText('Your bicycle goal is saved [1]')).toBeInTheDocument();
    expect(screen.getByText('Sources (1)')).toBeInTheDocument();
    expect(screen.getByText('Saving for a bicycle')).toBeInTheDocument();
    expect(screen.getByText('Month Outflow Grounded')).toBeInTheDocument();
    expect(screen.getByText('₹1,234.00')).toBeInTheDocument();
  });

  it('clears persisted memory after confirmation', async () => {
    vi.spyOn(window, 'confirm').mockReturnValue(true);
    aiApi.clearChatHistory.mockResolvedValue({ data: { cleared: true } });
    render(<AIChatAdvisorModal />);
    await screen.findByText('Your bicycle goal is saved [1]');
    fireEvent.click(screen.getByRole('button', { name: 'Clear saved conversation' }));
    expect(await screen.findByText(/Saved conversation memory cleared/)).toBeInTheDocument();
    expect(aiApi.clearChatHistory).toHaveBeenCalledOnce();
  });

  it('labels retrieved fallback responses explicitly', async () => {
    aiApi.getChatHistory.mockResolvedValue({ data: [] });
    aiApi.chat.mockResolvedValue({ data: { reply: 'Relevant records [1]', generation_mode: 'fallback', sources: saved[0].response.sources } });
    render(<AIChatAdvisorModal />);
    const input = await screen.findByRole('textbox', { name: 'Message to financial advisor' });
    await waitFor(() => expect(input).toBeEnabled());
    fireEvent.change(input, { target: { value: 'What is my goal?' } });
    fireEvent.click(screen.getByRole('button', { name: 'Send message' }));
    expect(await screen.findByText('AI unavailable · retrieved records')).toBeInTheDocument();
  });

  it('removes previous account messages when switching users', async () => {
    render(<AIChatAdvisorModal />);
    await screen.findByText('Your bicycle goal is saved [1]');
    aiApi.getChatHistory.mockResolvedValue({ data: [] });
    act(() => useAuthStore.setState({ user: { id: 'bob' } }));
    await waitFor(() => expect(screen.queryByText('Your bicycle goal is saved [1]')).not.toBeInTheDocument());
    expect(aiApi.getChatHistory).toHaveBeenCalledTimes(2);
  });
});
