import React, { useState, useRef, useEffect, useCallback } from 'react';
import { Mail, Calendar, Star } from 'lucide-react';
import { contactApi } from '@/src/Endpoints/contactApi';
import { feedbackApi } from '@/src/Endpoints/feedbackApi';
import { aiApi } from '@/src/Endpoints/aiApi';
import {
  settingsApi,
  normalizeRoomAvailability,
  type SiteSettings,
} from '@/src/Endpoints/settingsApi';
import { ensureCsrfToken } from '@/src/Libs/apiClient';
import { useDraggableBubble } from '@/src/Hooks/useDraggableBubble';
import { useCachedQuery } from '@/src/Hooks/useCachedQuery';
import { useServerStandby } from '@/src/Hooks/useServerStandby';
import { renderMessageContent } from './rizalMarkdown';
import { RizalInlineForms, type ChatFlowState } from './RizalInlineForms';

interface ChatMessage {
  sender: 'user' | 'rizal';
  text: string;
}

const CACHE_KEY = 'rizal_chat_history';
const CACHE_EXPIRY_MS = 2 * 60 * 60 * 1000; // 2 hours

interface RizalAssistantProps {
  isHidden?: boolean;
}

export const RizalAssistant: React.FC<RizalAssistantProps> = ({ isHidden = false }) => {
  const { isStandby } = useServerStandby();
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

    if (isStandby) {
      setIsClaudeGreenLight(false);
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
  }, [isExpanded, isStandby]);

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
    if (isStandby || !chatInput.trim() || isTyping) return;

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
                <RizalInlineForms
                  chatFlowState={chatFlowState}
                  formName={formName}
                  onFormNameChange={setFormName}
                  formEmail={formEmail}
                  onFormEmailChange={setFormEmail}
                  formSubject={formSubject}
                  onFormSubjectChange={setFormSubject}
                  formMessage={formMessage}
                  onFormMessageChange={setFormMessage}
                  formRoom={formRoom}
                  onFormRoomChange={setFormRoom}
                  formRating={formRating}
                  onFormRatingChange={setFormRating}
                  formFiles={formFiles}
                  onFormFilesChange={setFormFiles}
                  formError={formError}
                  onFormErrorChange={setFormError}
                  isSubmitting={isSubmitting}
                  roomAvailability={roomAvailability}
                  isRoomDropdownOpen={isRoomDropdownOpen}
                  onRoomDropdownOpenChange={setIsRoomDropdownOpen}
                  onEmailSubmit={handleEmailFormSubmit}
                  onReservationSubmit={handleReservationFormSubmit}
                  onRateSubmit={handleRateFormSubmit}
                  onCredentialRequestSubmit={handleCredentialRequestSubmit}
                  onCancel={handleCancelForm}
                />
              </div>
            </div>

            {/* AI Chat Input Box */}
            <div className="p-3 bg-white border-t border-gray-100 flex flex-col gap-3">
              {!isStandby && chatFlowState === 'suggestions' && !isTyping && (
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
              {isStandby && (
                <div
                  role="status"
                  aria-live="polite"
                  className="rounded-xl bg-[#001655]/5 border border-[#001655]/15 px-3 py-2 text-xs text-navy-dark leading-relaxed"
                >
                  Dr. Rizal AI, email, and room reservations are offline after hours (7:00 PM - 7:00 AM &amp; weekends PHT). Full services resume Monday-Friday at 7:00 AM.
                </div>
              )}
              <form onSubmit={handleChatTextSubmit} className="flex gap-2">
                <input
                  type="text"
                  value={chatInput}
                  onChange={(e) => setChatInput(e.target.value)}
                  maxLength={4000}
                  disabled={isStandby}
                  placeholder={
                    isStandby
                      ? "Offline after hours (Mon-Fri, 7:00 AM - 7:00 PM PHT)"
                      : isTyping
                        ? "Type your next message..."
                        : "Ask me anything..."
                  }
                  className="flex-1 bg-gray-50 border border-gray-200 rounded-full px-4 py-2 text-sm focus:outline-none focus:border-navy-mid/30 focus:ring-1 focus:ring-navy-mid/30 transition-all"
                />
                <button
                  type="submit"
                  disabled={isStandby || !chatInput.trim() || isTyping}
                  className="w-9 h-9 rounded-full bg-navy-mid text-white flex items-center justify-center hover:bg-navy-dark transition-colors disabled:opacity-40 disabled:cursor-not-allowed disabled:hover:bg-navy-mid shrink-0"
                  title={
                    isStandby
                      ? "Offline after hours (Mon-Fri, 7:00 AM - 7:00 PM PHT)"
                      : isTyping
                        ? "Please wait for Dr. Rizal to finish responding"
                        : "Send message"
                  }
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
