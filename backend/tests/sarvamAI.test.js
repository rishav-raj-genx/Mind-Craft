jest.mock('axios', () => ({
  post: jest.fn(),
}));

process.env.SARVAM_API_KEY = 'test-key';

const axios = require('axios');
const { generateStudyHint, transcribeAudio } = require('../src/services/sarvamAI');

describe('Sarvam AI service resilience', () => {
  beforeEach(() => {
    process.env.SARVAM_STT_MAX_ATTEMPTS = '2';
    process.env.SARVAM_RETRY_BASE_DELAY_MS = '1';
    process.env.SARVAM_RETRY_MAX_DELAY_MS = '1';
  });

  it('rejects oversized audio before making a provider request', async () => {
    await expect(transcribeAudio(Buffer.alloc(10 * 1024 * 1024 + 1), 'large.wav', 'audio/wav'))
      .rejects.toMatchObject({ code: 'AUDIO_TOO_LARGE', statusCode: 413 });
    expect(axios.post).not.toHaveBeenCalled();
  });

  it('retries transient provider failures', async () => {
    axios.post
      .mockRejectedValueOnce({ response: { status: 503, data: {} } })
      .mockResolvedValueOnce({ data: { transcript: 'hello', language_code: 'en-IN' } });
    const result = await transcribeAudio(Buffer.from('audio'), 'voice.wav', 'audio/wav');
    expect(result.transcript).toBe('hello');
    expect(axios.post).toHaveBeenCalledTimes(2);
  });

  it('sends the study hint request with a timeout', async () => {
    axios.post.mockReset();
    axios.post.mockResolvedValue({
      data: { choices: [{ message: { content: 'English: Compare the units on both sides.\nHindi: दोनों ओर की इकाइयों की तुलना करें।' } }] },
    });
    const before = process.env.SARVAM_CHAT_TIMEOUT_MS;
    process.env.SARVAM_CHAT_TIMEOUT_MS = '4321';
    try {
      await generateStudyHint({ title: 'Units in F = ma', content: 'Which unit does force have?', tag: 'physics' });
    } finally {
      if (before === undefined) delete process.env.SARVAM_CHAT_TIMEOUT_MS;
      else process.env.SARVAM_CHAT_TIMEOUT_MS = before;
    }

    expect(axios.post).toHaveBeenCalled();
    for (const args of axios.post.mock.calls) {
      expect(args).toHaveLength(3);
      expect(args[2].timeout).toBe(4321);
      expect(args[2].headers.Authorization).toBe('Bearer test-key');
    }
  });

  it('transcribes with the API key that is set at the time of the request', async () => {
    axios.post.mockReset();
    axios.post.mockResolvedValue({ data: { transcript: 'hello' } });
    process.env.SARVAM_API_KEY = 'new-key';
    try {
      await transcribeAudio(Buffer.from('audio'), 'voice.wav', 'audio/wav');
    } finally {
      process.env.SARVAM_API_KEY = 'test-key';
    }
    expect(axios.post.mock.calls[0][2].headers['api-subscription-key']).toBe('new-key');
  });

  it('does NOT retry permanent 4xx errors (400, 401, 403, 413)', async () => {
    const errorCodes = [400, 401, 403, 413];
    for (const status of errorCodes) {
      axios.post.mockReset();
      axios.post.mockRejectedValue({ response: { status, data: { message: `Error ${status}` } } });
      await expect(transcribeAudio(Buffer.from('audio'), 'voice.wav', 'audio/wav'))
        .rejects.toThrow();
      expect(axios.post).toHaveBeenCalledTimes(1);
    }
  });
});
