import React, { useState, useRef, useEffect, useCallback } from 'react';
import { Mail, Calendar, Star, ChevronDown } from 'lucide-react';
import { contactApi } from '@/src/Endpoints/contactApi';
import { feedbackApi } from '@/src/Endpoints/feedbackApi';
import { aiApi } from '@/src/Endpoints/aiApi';
import {
  settingsApi,
  RESERVATION_ROOMS,
  normalizeRoomAvailability,
  type SiteSettings,
} from '@/src/Endpoints/settingsApi';
import { ensureCsrfToken } from '@/src/Libs/apiClient';
import { useDraggableBubble } from '@/src/Hooks/useDraggableBubble';
import { useCachedQuery } from '@/src/Hooks/useCachedQuery';

type ChatFlowState = 'suggestions' | 'email-form' | 'reservation-form' | 'rate-form' | 'credential-request-form';

interface ChatMessage {
  sender: 'user' | 'rizal';
  text: string;
}

const CACHE_KEY = 'rizal_chat_history';
const CACHE_EXPIRY_MS = 2 * 60 * 60 * 1000; // 2 hours

interface RizalAssistantProps {
  isHidden?: boolean;
}

/**
 * Renders inline markdown tokens (links, code, bold, italic, bare URLs, emails)
 * safely and cleanly into React nodes so raw markdown never breaks bubble display.
 */
const renderInlineContent = (content: string): React.ReactNode => {
  if (!content) return null;

  // Regex matching markdown links, inline code, bold, URLs, emails, and italics
  const pattern = /(\[([^\]]+)\]\(((?:https?:\/\/|mailto:)[^\s)]+)\))|(`([^`]+)`)|(\*\*([^*]+)\*\*)|(__([^_]+)__)|(https?:\/\/[^\s<]+[^<.,:;"')\]\s])|([a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,})|(\*([^*]+)\*)|(\b_([^_]+)_\b)/g;

  const nodes: React.ReactNode[] = [];
  let lastIndex = 0;
  let match: RegExpExecArray | null;

  while ((match = pattern.exec(content)) !== null) {
    if (match.index > lastIndex) {
      nodes.push(content.substring(lastIndex, match.index));
    }

    const key = `inline-${match.index}`;

    if (match[1]) {
      // Markdown link: [label](url)
      nodes.push(
        <a
          key={key}
          href={match[3]}
          target="_blank"
          rel="noopener noreferrer"
          className="text-blue-600 underline hover:text-blue-800 break-all font-medium transition-colors"
        >
          {match[2]}
        </a>
      );
    } else if (match[4]) {
      // Inline code: `code`
      nodes.push(
        <code
          key={key}
          className="px-1.5 py-0.5 rounded bg-black/5 font-mono text-xs text-inherit"
        >
          {match[5]}
        </code>
      );
    } else if (match[6] || match[8]) {
      // Bold: **text** or __text__
      nodes.push(
        <strong key={key} className="font-semibold text-inherit">
          {match[7] || match[9]}
        </strong>
      );
    } else if (match[10]) {
      // Bare URL
      nodes.push(
        <a
          key={key}
          href={match[10]}
          target="_blank"
          rel="noopener noreferrer"
          className="text-blue-600 underline hover:text-blue-800 break-all font-medium transition-colors"
        >
          {match[10]}
        </a>
      );
    } else if (match[11]) {
      // Bare email
      nodes.push(
        <a
          key={key}
          href={`mailto:${match[11]}`}
          className="text-blue-600 underline hover:text-blue-800 break-all font-medium transition-colors"
        >
          {match[11]}
        </a>
      );
    } else if (match[12] || match[14]) {
      // Italic: *text* or _text_
      nodes.push(
        <em key={key} className="italic text-inherit">
          {match[13] || match[15]}
        </em>
      );
    }

    lastIndex = pattern.lastIndex;
  }

  if (lastIndex < content.length) {
    nodes.push(content.substring(lastIndex));
  }

  return nodes.length > 0 ? nodes : content;
};

/**
 * Parses message text into clean structured lines/blocks (headers, bullet points, numbered lists,
 * blockquotes, code fences, clean spacing) so raw markdown never breaks the bubble text.
 */
const renderMessageContent = (
  text: string,
  isUser: boolean,
  showCursor: boolean
): React.ReactNode => {
  if (!text) {
    return showCursor ? (
      <span className="inline-block w-1.5 h-3.5 ml-1 bg-[#C9A84C] animate-pulse align-middle" />
    ) : null;
  }

  const normalized = text.replace(/\r\n/g, '\n');
  const lines = normalized.split('\n');

  const elements: React.ReactNode[] = [];
  let inCodeBlock = false;
  let codeBuffer: string[] = [];

  for (let i = 0; i < lines.length; i++) {
    const rawLine = lines[i];
    const isLastLine = i === lines.length - 1;

    // Code block fences (```)
    if (rawLine.trim().startsWith('```')) {
      if (inCodeBlock) {
        elements.push(
          <pre
            key={`code-${i}`}
            className="my-1.5 p-2 rounded-lg bg-gray-900 text-gray-100 text-xs font-mono overflow-x-auto whitespace-pre"
          >
            <code>{codeBuffer.join('\n')}</code>
          </pre>
        );
        codeBuffer = [];
        inCodeBlock = false;
      } else {
        inCodeBlock = true;
        codeBuffer = [];
      }
      continue;
    }

    if (inCodeBlock) {
      codeBuffer.push(rawLine);
      if (isLastLine) {
        elements.push(
          <pre
            key={`code-${i}`}
            className="my-1.5 p-2 rounded-lg bg-gray-900 text-gray-100 text-xs font-mono overflow-x-auto whitespace-pre"
          >
            <code>{codeBuffer.join('\n')}</code>
            {showCursor && (
              <span className="inline-block w-1.5 h-3.5 ml-1 bg-[#C9A84C] animate-pulse align-middle" />
            )}
          </pre>
        );
      }
      continue;
    }

    // Empty line spacer
    if (rawLine.trim() === '') {
      elements.push(<div key={`spacer-${i}`} className="h-1.5" />);
      if (isLastLine && showCursor) {
        elements.push(
          <span key={`cursor-${i}`} className="inline-block w-1.5 h-3.5 ml-1 bg-[#C9A84C] animate-pulse align-middle" />
        );
      }
      continue;
    }

    // Horizontal divider
    if (/^(\-{3,}|\*{3,}|_{3,})$/.test(rawLine.trim())) {
      elements.push(<hr key={`hr-${i}`} className="my-2 border-gray-200" />);
      continue;
    }

    // Header (# Header)
    const headingMatch = rawLine.match(/^(#{1,6})\s+(.+)$/);
    if (headingMatch) {
      elements.push(
        <div key={`heading-${i}`} className="font-bold text-inherit mt-1.5 mb-0.5 first:mt-0">
          {renderInlineContent(headingMatch[2])}
          {isLastLine && showCursor && (
            <span className="inline-block w-1.5 h-3.5 ml-1 bg-[#C9A84C] animate-pulse align-middle" />
          )}
        </div>
      );
      continue;
    }

    // Blockquote (> Quote)
    const quoteMatch = rawLine.match(/^>\s*(.+)$/);
    if (quoteMatch) {
      elements.push(
        <div
          key={`quote-${i}`}
          className="border-l-2 border-navy-mid/40 pl-2 my-1 italic text-inherit opacity-90"
        >
          {renderInlineContent(quoteMatch[1])}
          {isLastLine && showCursor && (
            <span className="inline-block w-1.5 h-3.5 ml-1 bg-[#C9A84C] animate-pulse align-middle" />
          )}
        </div>
      );
      continue;
    }

    // Bullet List Item (- Item, * Item, • Item)
    const bulletMatch = rawLine.match(/^[-*•+]\s+(.+)$/);
    if (bulletMatch) {
      elements.push(
        <div key={`bullet-${i}`} className="flex items-start gap-1.5 my-0.5 first:mt-0 last:mb-0">
          <span className="text-navy-mid font-bold select-none shrink-0 mt-0.5 leading-none">•</span>
          <div className="flex-1 min-w-0">
            {renderInlineContent(bulletMatch[1])}
            {isLastLine && showCursor && (
              <span className="inline-block w-1.5 h-3.5 ml-1 bg-[#C9A84C] animate-pulse align-middle" />
            )}
          </div>
        </div>
      );
      continue;
    }

    // Ordered List Item (1. Item)
    const orderedMatch = rawLine.match(/^(\d+)[.)]\s+(.+)$/);
    if (orderedMatch) {
      elements.push(
        <div key={`ordered-${i}`} className="flex items-start gap-1.5 my-0.5 first:mt-0 last:mb-0">
          <span className="text-navy-mid font-semibold text-xs select-none shrink-0 mt-0.5">
            {orderedMatch[1]}.
          </span>
          <div className="flex-1 min-w-0">
            {renderInlineContent(orderedMatch[2])}
            {isLastLine && showCursor && (
              <span className="inline-block w-1.5 h-3.5 ml-1 bg-[#C9A84C] animate-pulse align-middle" />
            )}
          </div>
        </div>
      );
      continue;
    }

    // Standard text line
    elements.push(
      <div key={`line-${i}`} className="leading-relaxed">
        {renderInlineContent(rawLine)}
        {isLastLine && showCursor && (
          <span className="inline-block w-1.5 h-3.5 ml-1 bg-[#C9A84C] animate-pulse align-middle" />
        )}
      </div>
    );
  }

  return <>{elements}</>;
};

export const RizalAssistant: React.FC<RizalAssistantProps> = ({ isHidden = false }) => {
  const [isExpanded, setIsExpanded] = useState(false);
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [videoMode, setVideoMode] = useState<'waving' | 'reading'>('waving');
  const [videoReady, setVideoReady] = useState(false);
  const [isClaudeGreenLight, setIsClaudeGreenLight] = useState<boolean>(true);

  // Draggable magnetic bubble
  const { ref: bubbleRef, style: bubbleStyle, isDragging, side, bottomPx } = useDraggableBubble({
    storageKey: 'rizal_bubble_pos',
    defaultSide: 'right',
    defaultBottomPx: 30,
    emitMoveEvent: true,
  });

  // If the bubble is dragged to the top half of the screen, the modal should pop downwards
  const isTopHalf = bottomPx > (window.innerHeight / 2);

  // Chatbot state
  const [chatMessages, setChatMessages] = useState<ChatMessage[]>(() => {
    try {
      const cached = localStorage.getItem(CACHE_KEY);
      if (cached) {
        const { messages, timestamp } = JSON.parse(cached);
        if (Date.now() - timestamp < CACHE_EXPIRY_MS) {
          return messages;
        } else {
          // Expired
          localStorage.removeItem(CACHE_KEY);
        }
      }
    } catch (e) {
      console.error('Failed to parse chat cache', e);
    }
    return [{ sender: 'rizal', text: 'Hi! I am RIZAL. How can I help you today?' }];
  });
  const [chatFlowState, setChatFlowState] = useState<ChatFlowState>('suggestions');
  const [chatInput, setChatInput] = useState('');
  const [isTyping, setIsTyping] = useState(false);

  // Streaming scroll & abort controllers
  const chatContainerRef = useRef<HTMLDivElement>(null);
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const isUserNearBottomRef = useRef(true);
  const abortControllerRef = useRef<AbortController | null>(null);

  // Track user manual scrolling: only auto-scroll if user is already near bottom
  const handleScroll = () => {
    if (!chatContainerRef.current) return;
    const { scrollTop, scrollHeight, clientHeight } = chatContainerRef.current;
    isUserNearBottomRef.current = scrollHeight - scrollTop - clientHeight < 60;
  };

  const scrollToBottom = (force = false) => {
    if (chatContainerRef.current && (isUserNearBottomRef.current || force)) {
      chatContainerRef.current.scrollTop = chatContainerRef.current.scrollHeight;
    }
  };

  // Scroll chat on flow state changes, modal opening, or non-typing message changes
  useEffect(() => {
    if (!isTyping) {
      scrollToBottom(true);
    }
  }, [chatFlowState, isExpanded, isTyping]);

  // Abort in-flight requests when chat modal is closed, or pre-warm CSRF & refresh AI status when opened
  useEffect(() => {
    if (!isExpanded) {
      if (abortControllerRef.current) {
        abortControllerRef.current.abort();
        abortControllerRef.current = null;
      }
      return;
    }

    void aiApi.prewarmCsrf();
    let isCancelled = false;
    void aiApi.getStatus().then((status) => {
      if (!isCancelled) {
        setIsClaudeGreenLight(Boolean(status.claude_green_light));
      }
    });

    return () => {
      isCancelled = true;
    };
  }, [isExpanded]);

  // Abort on component unmount
  useEffect(() => {
    return () => {
      if (abortControllerRef.current) {
        abortControllerRef.current.abort();
        abortControllerRef.current = null;
      }
    };
  }, []);

  // Save chat to localStorage whenever it changes
  useEffect(() => {
    localStorage.setItem(CACHE_KEY, JSON.stringify({
      messages: chatMessages,
      timestamp: Date.now()
    }));
  }, [chatMessages]);

  // Form state for inline forms
  const [formName, setFormName] = useState('');
  const [formEmail, setFormEmail] = useState('');
  const [formSubject, setFormSubject] = useState('');
  const [formMessage, setFormMessage] = useState('');
  const [formRoom, setFormRoom] = useState('');
  const [formRating, setFormRating] = useState(0);
  const [formFiles, setFormFiles] = useState<File[]>([]);
  const [formError, setFormError] = useState('');
  const [isSubmitting, setIsSubmitting] = useState(false);
  const { data: cachedSettings, refetch: refetchSettings } = useCachedQuery<SiteSettings>({
    key: 'public:settings',
    fetcher: () => settingsApi.getSettings(),
    staleTimeMs: 60000,
    persistStorage: true,
    listenCmsUpdate: true,
  });

  const [roomAvailability, setRoomAvailability] = useState<Record<string, boolean>>(() =>
    normalizeRoomAvailability(cachedSettings?.room_availability)
  );
  const [isRoomDropdownOpen, setIsRoomDropdownOpen] = useState(false);

  useEffect(() => {
    if (!cachedSettings) return;
    const normalized = normalizeRoomAvailability(cachedSettings.room_availability);
    setRoomAvailability(normalized);
    setFormRoom((prev) => (prev && normalized[prev] === false ? '' : prev));
  }, [cachedSettings]);

  const refreshRoomAvailability = useCallback(async () => {
    try {
      const settings = await refetchSettings(true);
      if (settings) {
        const normalized = normalizeRoomAvailability(settings.room_availability);
        setRoomAvailability(normalized);
        setFormRoom((prev) => (prev && normalized[prev] === false ? '' : prev));
      }
    } catch {
      // Retain existing availability state if settings fetch fails
    }
  }, [refetchSettings]);

  useEffect(() => {
    if (chatFlowState === 'reservation-form') {
      void refreshRoomAvailability();
    } else {
      setIsRoomDropdownOpen(false);
    }
  }, [chatFlowState, refreshRoomAvailability]);

  const videoSrc = videoMode === 'waving'
    ? '/assets/rizal waiving 2.mp4'
    : '/assets/rizal reading.mp4';

  useEffect(() => {
    const vid = videoRef.current;
    if (vid && vid.readyState >= 2) {
      setVideoReady(true);
    }
  }, [videoSrc]);

  const resetFormFields = () => {
    setFormName('');
    setFormEmail('');
    setFormSubject('');
    setFormMessage('');
    setFormRoom('');
    setFormRating(0);
    setFormFiles([]);
    setFormError('');
    setIsRoomDropdownOpen(false);
  };

  const getDailyRatingCount = () => {
    const today = new Date().toDateString();
    try {
      const data = JSON.parse(localStorage.getItem('daily_ratings') || '{}');
      if (data.date === today) {
        return typeof data.count === 'number' ? data.count : 0;
      }
    } catch (e) {}
    // Fallback for old 'has_rated_today' flag if they rated exactly once today in old system
    if (localStorage.getItem('has_rated_today') === today) {
      return 1;
    }
    return 0;
  };

  const incrementDailyRatingCount = () => {
    const today = new Date().toDateString();
    const count = getDailyRatingCount();
    localStorage.setItem('daily_ratings', JSON.stringify({
      date: today,
      count: count + 1
    }));
  };

  // Listen for custom event from ExternalIframeModal or preview bubble
  useEffect(() => {
    const handleOpenChat = (e: Event) => {
      setIsExpanded(true);

      const customDetail = (e as CustomEvent<{ service?: string; mode?: string }>).detail;
      const service = customDetail?.service;
      const mode = customDetail?.mode;

      // If general mode or no specific service requested, simply open the chat without adding dummy messages or forcing forms
      if (!service || mode === 'general') {
        return;
      }

      // Specific credential request flow from external resources
      setChatMessages(prev => [
        ...prev,
        { sender: 'user', text: `I need access to ${service}.` },
        { sender: 'rizal', text: `I see you need credentials for ${service}. Please provide your name and email below so the admin can send them to you.` }
      ]);
      setFormSubject(`Credential Request for ${service}`);
      setChatFlowState('credential-request-form');
    };

    window.addEventListener('open-rizal-chat', handleOpenChat);
    return () => window.removeEventListener('open-rizal-chat', handleOpenChat);
  }, []);

  const handleSuggestionClick = (type: 'email' | 'reservation' | 'rate' | 'check-replies') => {
    const userTexts: Record<string, string> = {
      email: 'I would like to send an email.',
      reservation: 'I would like to reserve a room or table.',
      rate: 'I would like to rate you.',
      'check-replies': 'I want to check replies from the admin.'
    };
    const rizalReplies: Record<string, string> = {
      email: 'Sure! Please fill in the form below to send your email:',
      reservation: 'Great! Please provide your reservation details below. (Admin will message you if the vacancy is not available)',
      rate: 'We appreciate your feedback! Please rate us below:',
      'check-replies': 'Please enter your email address below to check for replies:',
    };

    setChatMessages(prev => [
      ...prev,
      { sender: 'user', text: userTexts[type] },
      { sender: 'rizal', text: rizalReplies[type] }
    ]);
    setChatFlowState(`${type}-form` as ChatFlowState);
    resetFormFields();
    if (type === 'reservation') {
      void refreshRoomAvailability();
    }
  };

  const handleChatTextSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!chatInput.trim() || isTyping) return;

    const userMsg = chatInput.trim();
    const currentHistory = chatMessages; // capture current state to send to backend

    // Cancel any existing in-flight request
    if (abortControllerRef.current) {
      abortControllerRef.current.abort();
    }
    const controller = new AbortController();
    abortControllerRef.current = controller;

    // Add user msg + empty rizal msg placeholders
    setChatMessages(prev => [
      ...prev,
      { sender: 'user', text: userMsg },
      { sender: 'rizal', text: '' }
    ]);

    setChatInput('');
    setIsTyping(true);
    setChatFlowState('suggestions'); // Ensure forms are closed when chatting
    setVideoMode('reading'); // Switch avatar to reading mode during thought & reply

    // Immediately snap to bottom to show user's sent message
    setTimeout(() => {
      if (chatContainerRef.current) {
        chatContainerRef.current.scrollTop = chatContainerRef.current.scrollHeight;
      }
    }, 0);

    try {
      // Send to backend which streams Ollama chunks
      await aiApi.chatStream(
        userMsg,
        currentHistory,
        (chunk) => {
          // Update chat messages immutably
          setChatMessages(prev => {
            const newMessages = [...prev];
            const lastIdx = newMessages.length - 1;
            if (lastIdx >= 0 && newMessages[lastIdx].sender === 'rizal') {
              newMessages[lastIdx] = {
                ...newMessages[lastIdx],
                text: newMessages[lastIdx].text + chunk
              };
            }
            return newMessages;
          });

          // Directly scroll to bottom without jitter if user is near bottom
          if (chatContainerRef.current && isUserNearBottomRef.current) {
            chatContainerRef.current.scrollTop = chatContainerRef.current.scrollHeight;
          }
        },
        controller.signal
      );
    } catch (err: unknown) {
      if ((err instanceof Error && err.name === 'AbortError') || controller.signal.aborted) {
        return;
      }
      console.error(err);
      setChatMessages(prev => {
        const newMessages = [...prev];
        const lastIdx = newMessages.length - 1;
        if (lastIdx >= 0 && newMessages[lastIdx].sender === 'rizal' && !newMessages[lastIdx].text) {
          newMessages[lastIdx] = {
            ...newMessages[lastIdx],
            text: 'Sorry, I am having trouble connecting to my AI brain right now.'
          };
        }
        return newMessages;
      });
    } finally {
      if (abortControllerRef.current === controller) {
        abortControllerRef.current = null;
      }
      setIsTyping(false);
      setVideoMode('waving'); // Return avatar to greeting mode
      if (chatContainerRef.current && isUserNearBottomRef.current) {
        chatContainerRef.current.scrollTop = chatContainerRef.current.scrollHeight;
      }
    }
  };

  const handleEmailFormSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setIsSubmitting(true);
    try {
      await ensureCsrfToken();
      // const validation = await contactApi.validateEmail(formEmail);
      // TODO(Temporary): Commented out for testing fake emails per user request
      // if (validation.is_disposable || !validation.is_domain_valid) {
      //   throw new Error('Temporary or disposable email addresses are not accepted, or domain is invalid.');
      // }

      await contactApi.submitContactMessage({
        message_type: 'EMAIL',
        name: formName,
        email: formEmail,
        subject: formSubject,
        message: formMessage
      }, formFiles);
      setChatMessages(prev => [...prev, {
        sender: 'rizal',
        text: 'Your email has been sent successfully to katipunan.library@jrmsu.edu.ph! Is there anything else I can help you with?'
      }]);
      setChatFlowState('suggestions');
      resetFormFields();
    } catch (err: unknown) {
      console.error(err);
      const errMessage = err instanceof Error ? err.message : '';
      const isRateLimit = errMessage.toLowerCase().includes('throttle') || errMessage.toLowerCase().includes('too many');
      const errorMessage = isRateLimit ? 'You have sent multiple requests! Please try again later.' : (errMessage || 'Sorry, there was an error sending your email. Please try again.');
      setChatMessages(prev => [...prev, { sender: 'rizal', text: errorMessage }]);
      setChatFlowState('suggestions');
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleReservationFormSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const isSelectedRoomAvailable = Boolean(formRoom && roomAvailability[formRoom] !== false);
    if (!isSelectedRoomAvailable) {
      setFormError('Please select an available room or table.');
      return;
    }
    setFormError('');
    setIsSubmitting(true);
    try {
      await ensureCsrfToken();
      await contactApi.validateEmail(formEmail);
      // TODO(Temporary): Commented out for testing fake emails per user request
      // if (validation.is_disposable || !validation.is_domain_valid) {
      //   throw new Error('Temporary or disposable email addresses are not accepted, or domain is invalid.');
      // }

      await contactApi.submitContactMessage({
        message_type: 'RESERVATION',
        name: formName,
        email: formEmail,
        subject: `Reservation: ${formRoom} - ${formSubject}`,
        message: formMessage
      });
      setChatMessages(prev => [...prev, {
        sender: 'rizal',
        text: 'Your reservation request has been submitted! The admin will contact you if the vacancy is not available. Is there anything else I can help you with?'
      }]);
      setChatFlowState('suggestions');
      resetFormFields();
    } catch (err: unknown) {
      console.error(err);
      const errMessage = err instanceof Error ? err.message : '';
      const isRateLimit = errMessage.toLowerCase().includes('throttle') || errMessage.toLowerCase().includes('too many');
      const errorMessage = isRateLimit ? 'You have sent multiple requests! Please try again later.' : (errMessage || 'Sorry, there was an error submitting your reservation. Please try again.');
      setChatMessages(prev => [...prev, { sender: 'rizal', text: errorMessage }]);
      setChatFlowState('suggestions');
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleRateFormSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (formRating === 0) {
      alert('Please select a star rating.');
      return;
    }
    setIsSubmitting(true);
    try {
      await ensureCsrfToken();
      await feedbackApi.submitFeedback({
        name: formName || 'Anonymous',
        email: formEmail || 'anonymous@user.com',
        category: 'Library Service',
        message: formMessage || `Rated ${formRating} stars`,
        rating: formRating
      });
      incrementDailyRatingCount();
      localStorage.setItem('has_rated_today', new Date().toDateString());
      setChatMessages(prev => [...prev, {
        sender: 'rizal',
        text: `Thank you for rating us ${formRating} star${formRating > 1 ? 's' : ''}! We really appreciate your feedback. Is there anything else I can help you with?`
      }]);
      setChatFlowState('suggestions');
      resetFormFields();
    } catch (err: unknown) {
      console.error(err);
      const errMessage = err instanceof Error ? err.message : '';
      const isRateLimit = errMessage.toLowerCase().includes('throttle') || errMessage.toLowerCase().includes('too many') || errMessage.toLowerCase().includes('already submitted');
      if (isRateLimit) {
        localStorage.setItem('has_rated_today', new Date().toDateString());
      }
      const errorMessage = isRateLimit ? 'You have already submitted a rating today! Please try again tomorrow.' : (errMessage || 'Sorry, there was an error submitting your rating. Please try again.');
      setChatMessages(prev => [...prev, { sender: 'rizal', text: errorMessage }]);
      setChatFlowState('suggestions');
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleCredentialRequestSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setIsSubmitting(true);
    try {
      await ensureCsrfToken();
      await contactApi.submitContactMessage({
        message_type: 'CREDENTIAL_REQUEST',
        name: formName,
        email: formEmail,
        subject: formSubject,
        message: 'I am requesting credentials to access this external library service.'
      });
      setChatMessages(prev => [...prev, {
        sender: 'rizal',
        text: 'Your request has been sent! The admin will review it and reply with the credentials to your email.'
      }]);
      setChatFlowState('suggestions');
      resetFormFields();
    } catch (err: unknown) {
      console.error(err);
      const errMessage = err instanceof Error ? err.message : '';
      const errorMessage = errMessage || 'Sorry, there was an error sending your request. Please try again.';
      setChatMessages(prev => [...prev, { sender: 'rizal', text: errorMessage }]);
      setChatFlowState('suggestions');
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleCancelForm = () => {
    setChatMessages(prev => [...prev, { sender: 'rizal', text: 'No problem! Is there anything else I can help you with?' }]);
    setChatFlowState('suggestions');
    resetFormFields();
  };

  // Input style constant
  const inputClass = "w-full border border-gray-300 rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-blue-500";

  // Render inline form inside chat scroll area
  const renderChatInlineForm = () => {
    if (chatFlowState === 'email-form') {
      return (
        <div className="bg-white rounded-xl border border-gray-200 p-3 shadow-sm">
          <form onSubmit={handleEmailFormSubmit} className="space-y-2">
            <input required type="text" placeholder="Name" maxLength={200} value={formName} onChange={e => setFormName(e.target.value)} className={inputClass} />
            <input required type="email" placeholder="Email" maxLength={254} value={formEmail} onChange={e => setFormEmail(e.target.value)} className={inputClass} />
            <input required type="text" placeholder="Subject" maxLength={255} value={formSubject} onChange={e => setFormSubject(e.target.value)} className={inputClass} />
            <textarea required placeholder="Message" rows={3} maxLength={1000} value={formMessage} onChange={e => setFormMessage(e.target.value)} className={`${inputClass} resize-none`} />

            <div className="flex flex-col gap-2">
              <label className="flex items-center gap-2 cursor-pointer text-sm text-gray-600 hover:text-blue-600 transition-colors">
                <svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" fill="currentColor" viewBox="0 0 256 256">
                  <path d="M213.66,82.34l-56-56A8,8,0,0,0,152,24H56A16,16,0,0,0,40,40V216a16,16,0,0,0,16,16H200a16,16,0,0,0,16-16V88A8,8,0,0,0,213.66,82.34ZM160,51.31,188.69,80H160ZM200,216H56V40h88V88a8,8,0,0,0,8,8h48V216ZM136,120v40H96a8,8,0,0,0,0,16h40v40a8,8,0,0,0,16,0V176h40a8,8,0,0,0,0-16H152V120a8,8,0,0,0-16,0Z"></path>
                </svg>
                <span>Attach Files (Max 10MB)</span>
                <input
                  type="file"
                  multiple
                  className="hidden"
                  accept=".png,.jpeg,.jpg,.gif,.docx,.xls,.xlsx,.pdf,.ppt,.pptx,.pub"
                  onChange={(e: React.ChangeEvent<HTMLInputElement>) => {
                    setFormError('');
                    const files: File[] = Array.from(e.target.files || []);
                    const allowedExts = ['png', 'jpeg', 'jpg', 'gif', 'docx', 'xls', 'xlsx', 'pdf', 'ppt', 'pptx', 'pub'];

                    const errors: string[] = [];
                    const validFiles = files.filter((f: File) => {
                      const ext = f.name.includes('.') ? (f.name.split('.').pop() || '').toLowerCase() : '';
                      if (!ext || !allowedExts.includes(ext)) {
                        errors.push(`Invalid type: ${f.name}`);
                        return false;
                      }
                      if (f.size > 10 * 1024 * 1024) {
                        errors.push(`File too large (>10MB): ${f.name}`);
                        return false;
                      }
                      return true;
                    });

                    // Check total size of all attached files
                    const totalSize = [...formFiles, ...validFiles].reduce((acc, curr) => acc + curr.size, 0);
                    if (totalSize > 10 * 1024 * 1024) {
                      errors.push(`Total attachment size cannot exceed 10MB.`);
                      // Don't add new files if they push us over the limit
                      validFiles.length = 0;
                    }

                    if (errors.length > 0) {
                      setFormError(errors.join(' | '));
                    }

                    if (validFiles.length > 0) {
                      setFormFiles(prev => [...prev, ...validFiles]);
                    }

                    // Reset input so same file can be selected again if removed
                    e.target.value = '';
                  }}
                />
              </label>
              {formError && (
                <div className="text-xs text-red-500 font-medium px-1 bg-red-50 p-2 rounded border border-red-100">
                  {formError}
                </div>
              )}
              {formFiles.length > 0 && (
                <div className="flex flex-wrap gap-2 mt-1">
                  {formFiles.map((f, i) => (
                    <div key={i} className="flex items-center gap-1 bg-blue-50 text-blue-700 px-2 py-1 rounded-md text-xs border border-blue-100">
                      <span className="truncate max-w-[120px]">{f.name}</span>
                      <button type="button" onClick={() => setFormFiles(prev => prev.filter((_, idx) => idx !== i))} className="text-blue-400 hover:text-blue-700 cursor-pointer p-0.5 rounded-full hover:bg-blue-100 transition-colors">
                        <svg xmlns="http://www.w3.org/2000/svg" width="12" height="12" fill="currentColor" viewBox="0 0 256 256"><path d="M205.66,194.34a8,8,0,0,1-11.32,11.32L128,139.31,61.66,205.66a8,8,0,0,1-11.32-11.32L116.69,128,50.34,61.66A8,8,0,0,1,61.66,50.34L128,116.69l66.34-66.35a8,8,0,0,1,11.32,11.32L139.31,128Z"></path></svg>
                      </button>
                    </div>
                  ))}
                </div>
              )}
            </div>

            <div className="flex gap-2">
              <button type="button" onClick={handleCancelForm} className="flex-1 py-2 rounded-lg border border-gray-300 text-gray-600 text-sm font-medium hover:bg-gray-50 transition-colors cursor-pointer">Cancel</button>
              <button type="submit" disabled={isSubmitting} className="flex-1 py-2 rounded-lg bg-blue-600 text-white text-sm font-medium hover:bg-blue-700 transition-colors cursor-pointer disabled:opacity-50">
                {isSubmitting ? 'Sending...' : 'Submit'}
              </button>
            </div>
          </form>
        </div>
      );
    }

    if (chatFlowState === 'reservation-form') {
      const allRoomsUnavailable = RESERVATION_ROOMS.every(
        (room) => roomAvailability[room] === false
      );
      const isSelectedRoomValid = Boolean(formRoom && roomAvailability[formRoom] !== false);

      return (
        <div className="bg-white rounded-xl border border-gray-200 p-3 shadow-sm">
          <form onSubmit={handleReservationFormSubmit} className="space-y-2">
            {/* Synced native select for form state consistency */}
            <select
              aria-hidden="true"
              tabIndex={-1}
              value={formRoom}
              onChange={(e) => {
                const val = e.target.value;
                if (!val || roomAvailability[val] !== false) {
                  setFormRoom(val);
                  setFormError('');
                }
              }}
              className="sr-only"
            >
              <option value="" disabled>Select Room/Table</option>
              {RESERVATION_ROOMS.map((room) => (
                <option key={room} value={room} disabled={roomAvailability[room] === false}>
                  {room}
                </option>
              ))}
            </select>

            <div className="relative">
              <button
                type="button"
                aria-haspopup="listbox"
                aria-expanded={isRoomDropdownOpen}
                onClick={() => setIsRoomDropdownOpen((prev) => !prev)}
                className={`${inputClass} bg-white flex items-center justify-between gap-2 text-left cursor-pointer ${
                  formRoom ? 'text-gray-800' : 'text-gray-500'
                }`}
              >
                <span className="truncate">{formRoom || 'Select Room/Table'}</span>
                <ChevronDown
                  size={16}
                  className={`text-gray-400 shrink-0 transition-transform ${
                    isRoomDropdownOpen ? 'rotate-180' : ''
                  }`}
                />
              </button>

              {isRoomDropdownOpen && (
                <div
                  role="listbox"
                  aria-label="Room or Table Availability"
                  className="mt-1.5 flex flex-col gap-1 p-1.5 rounded-lg border border-gray-200 bg-gray-50/80 shadow-inner"
                >
                  {RESERVATION_ROOMS.map((room) => {
                    const isAvailable = roomAvailability[room] !== false;
                    const isSelected = formRoom === room;
                    return (
                      <button
                        key={room}
                        type="button"
                        role="option"
                        aria-selected={isSelected}
                        disabled={!isAvailable}
                        aria-disabled={!isAvailable}
                        onClick={() => {
                          if (!isAvailable) return;
                          setFormRoom(room);
                          setFormError('');
                          setIsRoomDropdownOpen(false);
                        }}
                        className={`w-full flex items-center justify-between gap-2 px-2.5 py-2 rounded-md border text-xs font-medium text-left transition-colors ${
                          isAvailable
                            ? isSelected
                              ? 'text-blue-700 bg-blue-50 border-blue-400 cursor-pointer'
                              : 'text-gray-800 bg-white hover:bg-blue-50 border-gray-200 cursor-pointer'
                            : 'bg-gray-100 text-gray-400 border-gray-200 opacity-55 cursor-not-allowed pointer-events-none select-none'
                        }`}
                      >
                        <span className="truncate">{room}</span>
                        {!isAvailable && (
                          <span className="shrink-0 px-1.5 py-0.5 rounded-full text-[10px] font-medium bg-gray-200/80 text-gray-400">
                            Unavailable
                          </span>
                        )}
                      </button>
                    );
                  })}
                </div>
              )}
            </div>

            {allRoomsUnavailable && (
              <div className="text-xs text-amber-700 bg-amber-50 border border-amber-200 rounded-lg px-2.5 py-2 font-medium">
                All rooms and tables are currently unavailable for reservation. Please check back later.
              </div>
            )}

            {formError && (
              <div className="text-xs text-red-600 bg-red-50 border border-red-200 rounded-lg px-2.5 py-2 font-medium">
                {formError}
              </div>
            )}

            <input required type="text" placeholder="Name" value={formName} onChange={e => setFormName(e.target.value)} className={inputClass} />
            <input required type="email" placeholder="Email" value={formEmail} onChange={e => setFormEmail(e.target.value)} className={inputClass} />
            <input required type="text" placeholder="Subject" value={formSubject} onChange={e => setFormSubject(e.target.value)} className={inputClass} />
            <textarea required placeholder="Message" rows={3} value={formMessage} onChange={e => setFormMessage(e.target.value)} className={`${inputClass} resize-none`} />
            <div className="flex gap-2">
              <button type="button" onClick={handleCancelForm} className="flex-1 py-2 rounded-lg border border-gray-300 text-gray-600 text-sm font-medium hover:bg-gray-50 transition-colors cursor-pointer">Cancel</button>
              <button
                type="submit"
                disabled={isSubmitting || allRoomsUnavailable || !isSelectedRoomValid}
                className="flex-1 py-2 rounded-lg bg-blue-600 text-white text-sm font-medium hover:bg-blue-700 transition-colors cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed"
              >
                {isSubmitting ? 'Submitting...' : 'Submit'}
              </button>
            </div>
          </form>
        </div>
      );
    }

    if (chatFlowState === 'rate-form') {
      return (
        <div className="bg-white rounded-xl border border-gray-200 p-3 shadow-sm">
          <form onSubmit={handleRateFormSubmit} className="space-y-3">
            <div className="flex justify-center">
              <div className="chat-rating">
                {[5, 4, 3, 2, 1].map(star => (
                  <React.Fragment key={`chatstar-${star}`}>
                    <input checked={formRating === star} onChange={() => setFormRating(star)} name="chatRating" id={`chatstar${star}`} type="radio" />
                    <label htmlFor={`chatstar${star}`} />
                  </React.Fragment>
                ))}
              </div>
            </div>
            <textarea placeholder="Any comments? (optional)" rows={2} maxLength={1000} value={formMessage} onChange={e => setFormMessage(e.target.value)} className={`${inputClass} resize-none`} />
            <div className="flex gap-2">
              <button type="button" onClick={handleCancelForm} className="flex-1 py-2 rounded-lg border border-gray-300 text-gray-600 text-sm font-medium hover:bg-gray-50 transition-colors cursor-pointer">Cancel</button>
              <button type="submit" disabled={isSubmitting} className="flex-1 py-2 rounded-lg bg-blue-600 text-white text-sm font-medium hover:bg-blue-700 transition-colors cursor-pointer disabled:opacity-50">
                {isSubmitting ? 'Submitting...' : 'Submit Rating'}
              </button>
            </div>
          </form>
        </div>
      );
    }

    if (chatFlowState === 'credential-request-form') {
      return (
        <div className="bg-white rounded-xl border border-gray-200 p-3 shadow-sm">
          <form onSubmit={handleCredentialRequestSubmit} className="space-y-2">
            <input required type="text" placeholder="Your Name" value={formName} onChange={e => setFormName(e.target.value)} className={inputClass} />
            <input required type="email" placeholder="Your Email" value={formEmail} onChange={e => setFormEmail(e.target.value)} className={inputClass} />
            <div className="flex gap-2">
              <button type="button" onClick={handleCancelForm} className="flex-1 py-2 rounded-lg border border-gray-300 text-gray-600 text-sm font-medium hover:bg-gray-50 transition-colors cursor-pointer">Cancel</button>
              <button type="submit" disabled={isSubmitting} className="flex-1 py-2 rounded-lg bg-blue-600 text-white text-sm font-medium hover:bg-blue-700 transition-colors cursor-pointer disabled:opacity-50">
                {isSubmitting ? 'Sending...' : 'Request Credentials'}
              </button>
            </div>
          </form>
        </div>
      );
    }

    return null;
  };

  return (
    // Stay mounted in DOM at all times so the drag hook pre-calculates position.
    // Use opacity to hide/show instead of unmounting, to prevent position jumps.
    <div className={`transition-opacity duration-500 ${isHidden ? 'opacity-0 pointer-events-none' : 'opacity-100'}`}>
    <div ref={bubbleRef} style={bubbleStyle}>
      {/* Chat Panel — opens directly as chatbot, no options menu */}
      {isExpanded && (
        <>
          {isFullscreen && (
            <div
              className="fixed inset-0 z-[9999] bg-black/50 backdrop-blur-sm animate-modal-overlay"
              onClick={() => setIsFullscreen(false)}
            />
          )}
          <div className={`no-drag ${isFullscreen
              ? 'fixed top-1/2 left-1/2 -translate-x-1/2 -translate-y-1/2 z-[9999] w-[95vw] sm:w-[90vw] max-w-[800px] h-[90vh] sm:h-[85vh] max-h-[900px]'
              : `absolute ${isTopHalf ? 'top-[115%]' : 'bottom-[115%]'} ${side === 'left' ? 'left-0' : 'right-0'} z-50 w-[calc(100vw-2rem)] sm:w-80 max-w-[360px] max-h-[80vh] sm:max-h-[520px]`
            } bg-white rounded-2xl shadow-2xl overflow-hidden border border-gray-200 animate-modal-card flex flex-col transition-all duration-300`}
            style={{ touchAction: 'auto', userSelect: 'auto' }}
          >

            {/* Header */}
            <div className="bg-gradient-to-r from-blue-900 to-blue-600 p-4 text-white relative flex items-center justify-between shrink-0">
              <div>
                <div className="flex items-center gap-2">
                  <h3 className="text-lg font-bold">RIZAL</h3>
                  <span
                    className={`inline-block w-2.5 h-2.5 rounded-full ${
                      isClaudeGreenLight
                        ? 'bg-emerald-400 shadow-[0_0_8px_rgba(52,211,153,0.9)]'
                        : 'bg-amber-400 shadow-[0_0_6px_rgba(251,191,36,0.8)]'
                    }`}
                    title={
                      isClaudeGreenLight
                        ? 'Primary Cloud AI Active (Fast Hedged Mode)'
                        : 'Secondary Local AI Active (Offline/Fallback Mode)'
                    }
                  />
                </div>
                <p className="text-xs text-blue-200">Your Friendly Library Assistant</p>
              </div>
              <div className="flex items-center gap-1">
                <button
                  onClick={() => setIsFullscreen(!isFullscreen)}
                  className="p-1.5 text-white hover:text-white/70 hover:bg-white/10 rounded-lg transition-colors cursor-pointer"
                  title={isFullscreen ? "Minimize" : "Expand"}
                >
                  <span className="material-symbols-outlined text-[20px]">
                    {isFullscreen ? 'close_fullscreen' : 'open_in_full'}
                  </span>
                </button>
                <button
                  onClick={() => {
                    if (abortControllerRef.current) {
                      abortControllerRef.current.abort();
                      abortControllerRef.current = null;
                    }
                    setIsExpanded(false);
                  }}
                  className="p-1.5 text-white hover:text-white/70 hover:bg-white/10 rounded-lg transition-colors cursor-pointer"
                  title="Close"
                >
                  <span className="material-symbols-outlined text-xl">close</span>
                </button>
              </div>
            </div>

            {/* Chat messages scroll area */}
            <div
              ref={chatContainerRef}
              onScroll={handleScroll}
              className="flex-1 overflow-y-auto overscroll-contain p-4 space-y-3 bg-gray-50 relative"
              style={{ minHeight: '200px' }}
            >

              {/* Watermark — RIZAL intro (visible only when no user messages yet) */}
              {chatMessages.length <= 1 && chatFlowState === 'suggestions' && (
                <div className="absolute inset-0 flex items-center justify-center pointer-events-none select-none z-0 px-8">
                  <div className="text-center text-gray-200 text-xs leading-relaxed font-medium">
                    <p className="text-sm font-bold text-gray-300 mb-1">Heads up, Ilustrados!</p>
                    <p>Please meet RIZAL, your friendly</p>
                    <p><strong>R</strong> - Reference and</p>
                    <p><strong>I</strong> - Information</p>
                    <p><strong>Z</strong> - Zealous</p>
                    <p><strong>A</strong> - Assistance</p>
                    <p><strong>L</strong> - Librarian.</p>
                    <p className="mt-1">Feel free to connect with him.</p>
                  </div>
                </div>
              )}

              {/* Chat messages */}
              <div className="relative z-10 flex flex-col gap-3">
                {chatMessages.map((msg, idx) => {
                  // Don't render empty AI message placeholders
                  if (msg.sender === 'rizal' && msg.text === '') return null;
                  const isCurrentStreaming = msg.sender === 'rizal' && isTyping && idx === chatMessages.length - 1;

                  return (
                    <div key={idx} className={`flex ${msg.sender === 'user' ? 'justify-end' : 'justify-start'} animate-fade-in`}>
                      <div
                        className={`max-w-[85%] p-3 rounded-2xl text-sm shadow-sm break-words [overflow-wrap:anywhere] ${
                          msg.sender === 'user'
                            ? 'bg-gold-light text-navy-dark rounded-br-none'
                            : 'bg-white border border-gray-100 text-gray-700 rounded-bl-none'
                        }`}
                      >
                        {renderMessageContent(msg.text, msg.sender === 'user', isCurrentStreaming)}
                      </div>
                    </div>
                  );
                })}

                {isTyping && chatMessages[chatMessages.length - 1]?.text === '' && (
                  <div className="flex justify-start animate-fade-in">
                    <div className="max-w-[85%] p-3 rounded-2xl text-sm shadow-sm bg-white border border-gray-100 rounded-bl-none flex gap-1 items-center">
                      <span className="w-2 h-2 bg-gray-400 rounded-full animate-bounce"></span>
                      <span className="w-2 h-2 bg-gray-400 rounded-full animate-bounce" style={{ animationDelay: '0.2s' }}></span>
                      <span className="w-2 h-2 bg-gray-400 rounded-full animate-bounce" style={{ animationDelay: '0.4s' }}></span>
                    </div>
                  </div>
                )}

                {/* Inline form (rendered in chat scroll area) */}
                {renderChatInlineForm()}
              </div>
            </div>

            {/* AI Chat Input Box */}
            <div className="p-3 bg-white border-t border-gray-100 flex flex-col gap-3">
              {chatFlowState === 'suggestions' && !isTyping && (
                <div className="grid grid-cols-2 gap-2 animate-fade-in">
                  <button onClick={() => handleSuggestionClick('email')} className="flex items-center justify-center gap-2 bg-white text-navy-mid hover:bg-gold-light/20 border border-navy-mid/20 rounded-xl px-3 py-2 text-xs font-semibold transition-colors shadow-sm">
                    <Mail size={14} /> Send an Email
                  </button>
                  <button onClick={() => handleSuggestionClick('reservation')} className="flex items-center justify-center gap-2 bg-white text-navy-mid hover:bg-gold-light/20 border border-navy-mid/20 rounded-xl px-3 py-2 text-xs font-semibold transition-colors shadow-sm">
                    <Calendar size={14} /> Reserve a Room
                  </button>
                  {getDailyRatingCount() < 3 && (
                    <button onClick={() => handleSuggestionClick('rate')} className="col-span-2 flex items-center justify-center gap-2 bg-white text-navy-mid hover:bg-gold-light/20 border border-navy-mid/20 rounded-xl px-3 py-2 text-xs font-semibold transition-colors shadow-sm">
                      <Star size={14} /> Rate Us
                    </button>
                  )}
                </div>
              )}
              <form onSubmit={handleChatTextSubmit} className="flex gap-2">
                <input
                  type="text"
                  value={chatInput}
                  onChange={(e) => setChatInput(e.target.value)}
                  maxLength={4000}
                  placeholder={isTyping ? "Type your next message..." : "Ask me anything..."}
                  className="flex-1 bg-gray-50 border border-gray-200 rounded-full px-4 py-2 text-sm focus:outline-none focus:border-navy-mid/30 focus:ring-1 focus:ring-navy-mid/30 transition-all"
                />
                <button
                  type="submit"
                  disabled={!chatInput.trim() || isTyping}
                  className="w-9 h-9 rounded-full bg-navy-mid text-white flex items-center justify-center hover:bg-navy-dark transition-colors disabled:opacity-40 disabled:cursor-not-allowed disabled:hover:bg-navy-mid shrink-0"
                  title={isTyping ? "Please wait for Dr. Rizal to finish responding" : "Send message"}
                >
                  <span className="material-symbols-outlined text-[18px] ml-1">send</span>
                </button>
              </form>
            </div>
          </div>
        </>
      )}

      {/* AI Assistant Bubble */}
      <div
        className="relative float-bubble bubble-3d-container w-16 h-16 sm:w-20 sm:h-20 rounded-full border-2 border-blue-400 bg-gradient-to-br from-navy via-blue-700 to-navy-dark shadow-xl flex items-center justify-center shrink-0"
        style={{ width: '80px', height: '80px', maxWidth: '80px', maxHeight: '80px', flexShrink: 0 }}
      >
        <button
          onClick={() => !isDragging && setIsExpanded(!isExpanded)}
          className="relative bubble-3d-btn w-full h-full rounded-full overflow-hidden cursor-pointer flex items-center justify-center"
          style={{ width: '100%', height: '100%', maxWidth: '100%', maxHeight: '100%', borderRadius: '9999px', overflow: 'hidden', display: 'flex', alignItems: 'center', justifyContent: 'center' }}
          aria-label="Open RIZAL Assistant"
        >
          {/* Styled crest backdrop shown immediately while video buffers */}
          <div
            aria-hidden="true"
            className="absolute inset-0 flex items-center justify-center bg-gradient-to-br from-navy via-blue-700 to-navy-dark text-white select-none pointer-events-none"
          >
            <span className="flex items-center justify-center w-9 h-9 rounded-full border border-blue-300/50 bg-white/10 shadow-inner font-serif text-xl font-bold tracking-wider text-white">
              R
            </span>
          </div>

          <video
            ref={videoRef}
            id="rizal-video"
            key={videoSrc}
            preload="auto"
            autoPlay
            loop
            muted
            playsInline
            width="80"
            height="80"
            onLoadedData={() => setVideoReady(true)}
            onCanPlay={() => setVideoReady(true)}
            onPlaying={() => setVideoReady(true)}
            onError={() => setVideoReady(false)}
            className={`relative z-[1] w-full h-full object-cover rounded-full transition-opacity duration-300 ${
              videoReady ? 'opacity-100' : 'opacity-0'
            }`}
            style={{ width: '100%', height: '100%', maxWidth: '80px', maxHeight: '80px', objectFit: 'cover', borderRadius: '9999px', display: 'block' }}
          >
            <source src={videoSrc} type="video/mp4" />
          </video>
        </button>

        {/* Name Badge */}
        <span className="absolute bottom-0 left-1/2 -translate-x-1/2 bg-blue-600 text-white text-[10px] font-bold px-2 py-0.5 rounded-full pointer-events-none shadow-sm z-10 whitespace-nowrap">
          RIZAL
        </span>
      </div>
    </div>
    </div>
  );
};
