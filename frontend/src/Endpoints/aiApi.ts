import { apiClient, ensureCsrfToken, getCookie } from '@/src/Libs/apiClient';
import faqCacheRaw from '@/src/Assets/FAQ cache/faq_cache.json';

const faqCache: Record<string, string[]> = faqCacheRaw as Record<string, string[]>;

const STOP_WORDS = new Set([
  "a", "an", "the", "is", "are", "am", "was", "were", "be", "been", "being",
  "do", "does", "did", "have", "has", "had",
  "to", "in", "for", "on", "with", "as", "by", "at", "from", "of", "and", "or", "but",
  "it", "this", "that", "these", "those", "there", "here",
  "you", "your", "yours", "i", "me", "my", "mine", "myself", "we", "us", "our", "ours",
  "he", "him", "his", "she", "her", "hers", "they", "them", "their", "theirs", "themselves",
  "what", "where", "when", "why", "how", "can", "could", "will", "would", "should",
  "please", "pls", "tell", "give", "show", "about", "just"
]);

function tokenize(text: string): string[] {
  return text.toLowerCase().replace(/[^\w\s]/g, '').split(/\s+/).filter(w => w.length > 0 && !STOP_WORDS.has(w));
}

function areTokensMatching(t1: string, t2: string): boolean {
  if (t1 === t2) return true;
  // Suffix stemming for plurals and common verb forms
  if (t1 === t2 + 's' || t2 === t1 + 's') return true;
  if (t1 === t2 + 'es' || t2 === t1 + 'es') return true;
  if (t1 === t2 + 'ing' || t2 === t1 + 'ing') return true;
  // Safe prefix stemming (both tokens must be at least 4 characters to avoid false matches like "me" in "name")
  if (t1.length >= 4 && t2.length >= 4 && (t1.startsWith(t2) || t2.startsWith(t1))) return true;
  return false;
}

function findBestCachedAnswer(message: string): string | null {
  const normUserMsg = message.toLowerCase().replace(/[^\w\s]/g, '').trim();
  if (!normUserMsg || !['hi', 'hello', 'hey', 'wassup', 'good morning', 'good afternoon', 'good evening', 'how are you', 'thank you', 'bye', 'fuck', 'shit'].includes(normUserMsg)) return null;

  // 1. Direct normalized exact match bypass
  for (const [question, answers] of Object.entries(faqCache)) {
    const normQ = question.toLowerCase().replace(/[^\w\s]/g, '').trim();
    if (normUserMsg === normQ) {
      return answers[Math.floor(Math.random() * answers.length)];
    }
  }

  // 2. Tokenized Bidirectional Similarity Match
  const userTokens = tokenize(message);
  if (userTokens.length === 0) return null;

  let bestMatch: string | null = null;
  let highestScore = 0;

  for (const [question, answers] of Object.entries(faqCache)) {
    const qTokens = tokenize(question);
    if (qTokens.length === 0) continue;

    // Safety guard: Single-token FAQ questions (e.g., 'name', 'wifi') should not hijack multi-token complex user queries
    if (qTokens.length === 1 && userTokens.length > 2) {
      continue;
    }

    let matchCount = 0;
    for (const qt of qTokens) {
      if (userTokens.some(ut => areTokensMatching(ut, qt))) {
        matchCount++;
      }
    }

    if (matchCount === 0) continue;

    // Sørensen-Dice Bidirectional Coefficient: (2 * matchCount) / (|userTokens| + |qTokens|)
    const score = (2 * matchCount) / (userTokens.length + qTokens.length);
    if (score >= 0.6 && score > highestScore) {
      highestScore = score;
      bestMatch = answers[Math.floor(Math.random() * answers.length)];
    }
  }

  return bestMatch;
}

export interface ChatMessage {
  sender: 'user' | 'rizal';
  text: string;
}

export interface AIProviderStatus {
  mode: string;
  primary_provider: string;
  claude_configured: boolean;
  claude_green_light: boolean;
  ollama_configured: boolean;
  ollama_healthy: boolean;
  strategy_approach?: string;
}

export interface DraftReplyPayload {
  sender_name?: string;
  sender_email?: string;
  subject?: string;
  message_text?: string;
  inquiry_type?: string;
}

export interface DraftReplyOptions {
  signal?: AbortSignal;
  idempotencyKey?: string;
}

function fnv1a32(input: string, seed = 0x811c9dc5): string {
  let hash = seed >>> 0;
  for (let i = 0; i < input.length; i += 1) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash.toString(16).padStart(8, '0');
}

function buildDraftReplyIdempotencyKey(data: DraftReplyPayload): string {
  const normalized = [
    (data.sender_name ?? '').trim().toLowerCase(),
    (data.sender_email ?? '').trim().toLowerCase(),
    (data.subject ?? '').trim(),
    (data.message_text ?? '').trim(),
    (data.inquiry_type ?? '').trim().toLowerCase(),
  ].join('\u001f');

  const primary = fnv1a32(normalized, 0x811c9dc5);
  const secondary = fnv1a32(`${normalized.length}:${normalized}`, 0x9e3779b1);
  return `draft-${primary}${secondary}`;
}

function getSeenAnswers(): string[] {
  const cacheStr = localStorage.getItem('ai_seen_answers');
  const cacheDate = localStorage.getItem('ai_seen_date');
  const todayDate = new Date().toDateString(); 

  // Midnight wipe: if the saved date doesn't match today's date, clear it.
  if (cacheDate !== todayDate) {
    localStorage.removeItem('ai_seen_answers');
    localStorage.setItem('ai_seen_date', todayDate);
    return [];
  }
  
  if (!cacheStr) return [];
  try {
    return JSON.parse(cacheStr);
  } catch(e) {
    return [];
  }
}

function addSeenAnswer(answer: string) {
  const seen = getSeenAnswers();
  if (!seen.includes(answer)) {
    seen.push(answer);
    localStorage.setItem('ai_seen_answers', JSON.stringify(seen));
  }
}

export const aiApi = {
  /**
   * Pre-warm the CSRF cookie before the user submits an AI prompt
   */
  prewarmCsrf: (): Promise<void> => ensureCsrfToken(),

  /**
   * Fetch current AI provider routing and health status
   */
  getStatus: async (): Promise<AIProviderStatus> => {
    try {
      const data: AIProviderStatus = await apiClient('/ai/status/', {
        method: 'GET',
      });
      return data;
    } catch {
      return {
        mode: 'claude_first',
        primary_provider: 'claude',
        claude_configured: true,
        claude_green_light: true,
        ollama_configured: true,
        ollama_healthy: true,
      };
    }
  },

  /**
   * Send a message to the backend AI service (Ollama)
   * @param message The user's new message
   * @param history The recent chat history for context
   */
  chat: async (message: string, history: ChatMessage[]): Promise<{ response: string }> => {
    return apiClient('/ai/chat/', {
      method: 'POST',
      body: JSON.stringify({ message, history, seen_answers: getSeenAnswers() }),
    });
  },

  /**
   * Auto-draft a contextual email reply using AI (Staff only)
   */
  draftReply: async (
    data: DraftReplyPayload,
    options?: DraftReplyOptions,
  ): Promise<{ draft: string }> => {
    const resolvedKey =
      options?.idempotencyKey && options.idempotencyKey.trim()
        ? options.idempotencyKey.trim()
        : buildDraftReplyIdempotencyKey(data);

    return apiClient('/ai/draft-reply/', {
      method: 'POST',
      body: JSON.stringify(data),
      signal: options?.signal,
      idempotencyKey: resolvedKey,
    });
  },

  /**
   * Send a message to the backend AI service (Ollama) and read the response as a real-time stream.
   * @param message The user's new message
   * @param history The recent chat history for context
   * @param onChunk Callback triggered when a new chunk of text arrives
   * @param signal Optional AbortSignal to cancel in-flight stream
   */
  chatStream: async (
    message: string,
    history: ChatMessage[],
    onChunk: (chunk: string) => void,
    signal?: AbortSignal
  ): Promise<void> => {
    // 1. Semantic Cache Intercept
    const cachedAnswer = findBestCachedAnswer(message);
    if (cachedAnswer) {
      const words = cachedAnswer.split(/(\s+)/); // Preserve whitespace
      for (const word of words) {
        if (signal?.aborted) return;
        if (word) {
          onChunk(word);
          await new Promise(r => setTimeout(r, 12)); // Smooth typing cadence (~12ms delay)
        }
      }
      return;
    }

    // 2. API Fallback (Ollama streaming via Daphne ASGI)
    let apiBase = (import.meta.env.VITE_API_BASE_URL || '/api').replace(/\/+$/, '');
    if (!apiBase.endsWith('/api')) {
      apiBase = `${apiBase}/api`;
    }
    const url = `${apiBase}/ai/chat/`;
    const payload = JSON.stringify({ message, history, seen_answers: getSeenAnswers() });

    await ensureCsrfToken();

    const postStreamRequest = async (): Promise<Response> => {
      const csrf = getCookie('csrftoken') || '';
      return fetch(url, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-CSRFToken': csrf
        },
        credentials: 'include',
        signal,
        body: payload
      });
    };

    let response = await postStreamRequest();

    // Retry once on 403 after explicitly refreshing the CSRF cookie from /csrf/
    if (response.status === 403) {
      try {
        await fetch(`${apiBase}/csrf/`, { credentials: 'include', signal });
      } catch (err) {
        if (signal?.aborted) throw err;
      }
      await ensureCsrfToken();
      response = await postStreamRequest();
    }

    if (!response.ok) {
      let errorMsg = response.statusText || `HTTP Error ${response.status}`;
      try {
        const errorData = await response.json();
        if (errorData && typeof errorData === 'object') {
          if (typeof errorData.detail === 'string' && errorData.detail.trim()) {
            errorMsg = errorData.detail;
          } else if (typeof errorData.error === 'string' && errorData.error.trim()) {
            errorMsg = errorData.error;
          } else if (typeof errorData.message === 'string' && errorData.message.trim()) {
            errorMsg = errorData.message;
          }
        }
      } catch {
        // Keep fallback HTTP status error message when response body is not JSON
      }
      throw new Error(errorMsg);
    }

    if (!response.body) {
      throw new Error('ReadableStream not supported.');
    }

    const reader = response.body.getReader();
    const decoder = new TextDecoder('utf-8');
    let fullAnswer = '';

    while (true) {
      if (signal?.aborted) {
        reader.cancel();
        return;
      }
      const { done, value } = await reader.read();
      if (done) {
        if (fullAnswer.trim()) {
          addSeenAnswer(fullAnswer.trim());
        }
        break;
      }
      const chunk = decoder.decode(value, { stream: true });
      if (chunk) {
        fullAnswer += chunk;
        onChunk(chunk);
      }
    }
  },
};
