const mockGenerateContent = jest.fn();

jest.mock('@google/genai', () => ({
  GoogleGenAI: jest.fn().mockImplementation(() => ({
    models: {
      generateContent: (...args) => mockGenerateContent(...args),
    },
  })),
}));

const {
  generateStudyHint,
  generateStudyHintWithStatus,
  DEFAULT_MODEL,
} = require('../src/services/aiHintService');

describe('Gemini AI study hint service resilience', () => {
  const ORIGINAL_ENV = { ...process.env };

  beforeEach(() => {
    jest.clearAllMocks();
    process.env = {
      ...ORIGINAL_ENV,
      GEMINI_API_KEY: 'test-gemini-key',
      GEMINI_MODEL: 'gemini-3.5-flash-lite',
      GEMINI_HINT_MAX_ATTEMPTS: '3',
      GEMINI_RETRY_BASE_DELAY_MS: '1',
      GEMINI_RETRY_MAX_DELAY_MS: '2',
      GEMINI_HINT_FALLBACK: 'true',
      GEMINI_HINT_TIMEOUT_MS: '5000',
    };
  });

  afterAll(() => {
    process.env = ORIGINAL_ENV;
  });

  it('returns deterministic bilingual fallback when GEMINI_API_KEY is unset and fallback enabled', async () => {
    delete process.env.GEMINI_API_KEY;
    const result = await generateStudyHint({
      title: 'Why does recursion need a base case?',
      content: 'My recursive function keeps throwing stack overflow.',
      tag: '#DSA',
    });

    expect(result.fallback).toBe(true);
    expect(result.hint).toMatch(/English:/);
    expect(result.hint).toMatch(/Hindi:/);
    expect(result.hint).toMatch(/base case/i);
    expect(result.warning).toMatch(/GEMINI_API_KEY/);
    expect(mockGenerateContent).not.toHaveBeenCalled();
  });

  it('throws 503 when GEMINI_API_KEY is unset and GEMINI_HINT_FALLBACK=false', async () => {
    delete process.env.GEMINI_API_KEY;
    process.env.GEMINI_HINT_FALLBACK = 'false';

    await expect(
      generateStudyHint({
        title: 'Recursion base case',
        content: 'How does stopping work?',
        tag: '#DSA',
      }),
    ).rejects.toMatchObject({ statusCode: 503 });
  });

  it('passes AbortSignal timeout, systemInstruction, and supports description/topic/language aliases', async () => {
    process.env.GEMINI_HINT_TIMEOUT_MS = '4321';
    mockGenerateContent.mockResolvedValue({
      text: 'English: Compare units on both sides of F = ma.\nHindi: F = ma के दोनों पक्षों की इकाइयों की तुलना करें।',
      modelVersion: 'gemini-3.5-flash-lite',
      usageMetadata: { promptTokenCount: 30, candidatesTokenCount: 25, totalTokenCount: 55 },
    });

    const result = await generateStudyHint({
      title: 'Units in F = ma',
      description: 'What unit does force use?',
      topic: '#Physics',
      language: 'hi-IN',
    });

    expect(result.fallback).toBe(false);
    expect(result.model).toBe(DEFAULT_MODEL);
    expect(result.usage).toEqual({
      prompt_tokens: 30,
      completion_tokens: 25,
      total_tokens: 55,
    });
    expect(mockGenerateContent).toHaveBeenCalledTimes(1);
    const callArg = mockGenerateContent.mock.calls[0][0];
    expect(callArg.model).toBe('gemini-3.5-flash-lite');
    expect(callArg.contents).toContain('Subject/tag: #Physics');
    expect(callArg.contents).toContain('Question details: What unit does force use?');
    expect(callArg.config.abortSignal).toBeInstanceOf(AbortSignal);
    expect(callArg.config.systemInstruction).toContain('Hindi in Devanagari');
  });

  it('retries strictly on 429 and 5xx errors and succeeds when a retry passes', async () => {
    mockGenerateContent
      .mockRejectedValueOnce(Object.assign(new Error('Rate limited'), { status: 429 }))
      .mockRejectedValueOnce(Object.assign(new Error('Backend unavailable'), { status: 503 }))
      .mockResolvedValueOnce({
        text: 'English: Trace each recursive frame on the call stack.\nHindi: Call stack पर हर recursive frame को trace करें।',
        modelVersion: 'gemini-3.5-flash-lite',
      });

    const result = await generateStudyHint({
      title: 'Recursion trace',
      content: 'How does the call stack unwind?',
      tag: '#DSA',
    });

    expect(mockGenerateContent).toHaveBeenCalledTimes(3);
    expect(result.fallback).toBe(false);
    expect(result.hint).toContain('call stack');
  });

  it('does NOT retry permanent 4xx errors (400, 401, 403, 404)', async () => {
    process.env.GEMINI_HINT_FALLBACK = 'false';
    const statuses = [400, 401, 403, 404];
    for (const status of statuses) {
      mockGenerateContent.mockReset();
      mockGenerateContent.mockRejectedValueOnce(Object.assign(new Error(`Error ${status}`), { status }));
      await expect(
        generateStudyHint({
          title: 'Binary search bounds',
          content: 'Why use <= instead of < ?',
          tag: '#DSA',
        }),
      ).rejects.toThrow();
      expect(mockGenerateContent).toHaveBeenCalledTimes(1);
    }
  });

  it('retries once with stricter prompt when Gemini returns a generic hint', async () => {
    mockGenerateContent
      .mockResolvedValueOnce({
        text: 'English: Start by identifying the core idea and break the question into definitions.\nHindi: पहले मुख्य अवधारणा पहचानें।',
      })
      .mockResolvedValueOnce({
        text: 'English: A pointer holds a memory address, so dereferencing reads the target box.\nHindi: Pointer memory address रखता है, dereferencing से value मिलती है।',
      });

    const result = await generateStudyHint({
      title: 'Pointer dereferencing',
      content: 'What does *ptr return?',
      tag: '#DSA',
    });

    expect(mockGenerateContent).toHaveBeenCalledTimes(2);
    expect(result.fallback).toBe(false);
    expect(result.hint).toMatch(/memory address/i);
  });

  it('falls back gracefully on empty response and redacts API keys in errors', async () => {
    mockGenerateContent.mockResolvedValueOnce({ text: '   ' });
    const emptyResult = await generateStudyHint({
      title: 'Stack LIFO',
      content: 'Why is push/pop O(1)?',
      tag: '#DSA',
    });
    expect(emptyResult.fallback).toBe(true);
    expect(emptyResult.hint).toMatch(/LIFO/i);

    const fakeKey = 'AIzaSyFakeSecretKey1234567890abcdefGHIJ';
    mockGenerateContent.mockRejectedValueOnce(
      Object.assign(new Error(`Invalid key ${fakeKey}`), { status: 400 }),
    );
    const statusResult = await generateStudyHintWithStatus({
      title: 'Queue FIFO',
      content: 'How does dequeue work?',
      tag: '#DSA',
    });
    expect(statusResult.provider).toBe('gemini');
    expect(statusResult.status).toBe('FALLBACK');
    expect(statusResult.error).not.toContain(fakeKey);
    expect(statusResult.error).toContain('[REDACTED_KEY]');
  });

  it('aborts and retries when Gemini hangs past GEMINI_HINT_TIMEOUT_MS', async () => {
    process.env.GEMINI_HINT_TIMEOUT_MS = '30';
    process.env.GEMINI_HINT_MAX_ATTEMPTS = '2';

    mockGenerateContent.mockImplementationOnce(({ config }) => new Promise((_resolve, reject) => {
      config.abortSignal.addEventListener('abort', () => {
        reject(Object.assign(new Error('aborted'), { name: 'AbortError' }));
      });
    }));
    mockGenerateContent.mockResolvedValueOnce({
      text: 'English: Compare BFS queue traversal vs DFS stack traversal.\nHindi: BFS queue और DFS stack traversal की तुलना करें।',
    });

    const result = await generateStudyHint({
      title: 'BFS vs DFS',
      content: 'When should I use BFS over DFS?',
      tag: '#DSA',
    });

    expect(mockGenerateContent).toHaveBeenCalledTimes(2);
    expect(result.fallback).toBe(false);
    expect(result.hint).toContain('BFS');
  });
});
