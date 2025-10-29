import { describe, it, expect, beforeAll } from 'vitest';
import { z } from 'zod';
import {
  Agent,
  Runner,
  setDefaultModelProvider,
  setTracingDisabled,
  ModelRequest,
  ModelResponse,
  Model,
  AgentInputItem,
} from '../src';
import { tool } from '../src/tool';
import { Usage } from '../src/usage';
import { FakeModelProvider } from './stubs';

// Test for issue #629: conversationId should work with AI SDK models
// that don't support server-managed conversation state

describe('conversationId with AI SDK models', () => {
  beforeAll(() => {
    setTracingDisabled(true);
    setDefaultModelProvider(new FakeModelProvider());
  });

  it('should work with models that return FAKE_ID', async () => {
    // This simulates an AI SDK model that doesn't support server-managed conversation state
    class FakeAiSdkModel implements Model {
      public requests: ModelRequest[] = [];
      private responseIndex = 0;
      private responses: ModelResponse[] = [
        {
          // First response: assistant message + tool call
          output: [
            {
              type: 'message',
              role: 'assistant',
              content: [
                { type: 'output_text', text: 'Let me check the weather.' },
              ],
              status: 'completed',
            },
            {
              type: 'function_call',
              callId: 'call-1',
              name: 'get_weather',
              arguments: JSON.stringify({ city: 'Fuzhou' }),
              status: 'completed',
            },
          ],
          usage: new Usage({ inputTokens: 10, outputTokens: 20 }),
          responseId: 'FAKE_ID', // AI SDK models return 'FAKE_ID'
        },
        {
          // Second response: final message
          output: [
            {
              type: 'message',
              role: 'assistant',
              content: [
                {
                  type: 'output_text',
                  text: 'The weather in Fuzhou is sunny.',
                },
              ],
              status: 'completed',
            },
          ],
          usage: new Usage({ inputTokens: 15, outputTokens: 25 }),
          responseId: 'FAKE_ID',
        },
      ];

      async getResponse(request: ModelRequest): Promise<ModelResponse> {
        this.requests.push(request);
        return this.responses[this.responseIndex++];
      }

      async *getStreamedResponse(): AsyncIterable<any> {
        // Not implemented for this test
        yield { type: 'response_done' };
      }
    }

    const fakeModel = new FakeAiSdkModel();

    const weatherTool = tool({
      name: 'get_weather',
      description: 'Get the weather for a specified city',
      parameters: z.object({
        city: z.string().describe('The name of the city'),
      }),
      execute: ({ city }: { city: string }) => {
        return `The weather in ${city} is sunny.`;
      },
    });

    const agent = new Agent({
      name: 'weatherAgent',
      model: fakeModel,
      tools: [weatherTool],
      instructions: 'You are a weather assistant.',
    });

    const runner = new Runner();
    const result = await runner.run(agent, 'What is the weather in Fuzhou?', {
      conversationId: 'abc',
    });

    // Should complete successfully
    expect(result.finalOutput).toBe('The weather in Fuzhou is sunny.');

    // Should have made 2 requests
    expect(fakeModel.requests).toHaveLength(2);

    // First request: should have user message
    const firstInput = fakeModel.requests[0].input as AgentInputItem[];
    expect(Array.isArray(firstInput)).toBe(true);
    expect(firstInput).toHaveLength(1);
    expect(firstInput[0]).toMatchObject({
      role: 'user',
      content: 'What is the weather in Fuzhou?',
    });

    // Second request: should have FULL HISTORY (user message + assistant message + tool call + tool result)
    // because the model doesn't support server-managed state (returns FAKE_ID)
    const secondInput = fakeModel.requests[1].input as AgentInputItem[];
    expect(Array.isArray(secondInput)).toBe(true);
    // Should have: user message, assistant message, tool call, tool result
    expect(secondInput.length).toBeGreaterThan(1); // At least user message and tool result

    // Should have the tool result
    const toolResult = secondInput.find(
      (item: any) => item.type === 'function_call_result',
    );
    expect(toolResult).toBeDefined();
    expect(toolResult).toMatchObject({
      type: 'function_call_result',
      callId: 'call-1',
      name: 'get_weather',
    });

    // conversationId should still be passed through to the model
    expect(fakeModel.requests[0].conversationId).toBe('abc');
    expect(fakeModel.requests[1].conversationId).toBe('abc');
  });
});
