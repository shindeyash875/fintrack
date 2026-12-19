import React from 'react';
import { render, screen, fireEvent } from '@testing-library/react';
import { describe, it, expect, vi } from 'vitest';
import { AIChatAdvisorModal } from '../components/ai/AIChatAdvisorModal';
import { aiApi } from '../api/endpoints/ai';
import { useUIStore } from '../store/useUIStore';
import { useAuthStore } from '../store/useAuthStore';

vi.mock('../api/endpoints/ai', () => ({ aiApi: { chat: vi.fn(), getChatHistory: vi.fn() } }));
vi.mock('recharts', async () => ({ ...await vi.importActual('recharts'), ResponsiveContainer: () => null }));

describe('Finny decision copilot', () => {
  it('sends a scenario prompt and presents the returned cash-flow comparison in chat', async () => {
    Element.prototype.scrollIntoView = vi.fn();
    useUIStore.setState({ isGlobalAIChatOpen: true });
    useAuthStore.setState({ user: { id: 'test-user' } });
    aiApi.getChatHistory.mockResolvedValue({ data: [] });
    aiApi.chat.mockResolvedValue({ data: { reply: 'Projected shortfall on 2027-01-05.', decision_simulation: { buffer: 2000, timeline: [{ label: '05 Jan', baseline: 9500, simulated: -2500 }] } } });
    render(<AIChatAdvisorModal />);
    fireEvent.click(await screen.findByRole('button', { name: /Can I buy a.*phone today/ }));
    expect(await screen.findByText(/Projected shortfall on/)).toBeInTheDocument();
    expect(screen.getByText('30-day cash-flow comparison')).toBeInTheDocument();
    expect(aiApi.chat).toHaveBeenCalledWith(expect.objectContaining({ message: 'Can I buy a ₹12,000 phone today?' }));
  });
});
