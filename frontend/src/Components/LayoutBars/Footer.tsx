import React, { useState } from 'react';
import { Link } from 'react-router';
import { useIntersectionObserver } from '@/src/Hooks/useIntersectionObserver';
import { X, Mail, Phone, ExternalLink, Copy, Check } from 'lucide-react';
import { assets } from '@/src/Libs/Assets/data';
import { settingsApi, type SiteSettings } from '@/src/Endpoints/settingsApi';
import { useCachedQuery } from '@/src/Hooks/useCachedQuery';
import { DefaultFloatingModalCard } from '@/src/Shared/DefaultFloatingModalCard';
import { prefetchRoute } from '@/src/Libs/routePrefetch';

const DEFAULT_FOOTER_SETTINGS: Pick<
  SiteSettings,
  'library_name' | 'contact_email' | 'alternate_email' | 'phone_number' | 'address'
> = {
  library_name: 'JRMSU Katipunan Campus Library',
  contact_email: 'katipunan.library@jrmsu.edu.ph',
  alternate_email: 'jrmsukclibrary@gmail.com',
  phone_number: '',
  address: 'Katipunan, Zamboanga del Norte',
};

export const Footer: React.FC = () => {
  const [ref, isVisible] = useIntersectionObserver({ threshold: 0.1 });
  const [isTermsOpen, setIsTermsOpen] = useState(false);
  const [isContactModalOpen, setIsContactModalOpen] = useState(false);
  const [copiedField, setCopiedField] = useState<string | null>(null);

  const { data: fetchedSettings } = useCachedQuery<SiteSettings>({
    key: 'public:settings',
    fetcher: () => settingsApi.getSettings(),
    staleTimeMs: 15_000,
    persistStorage: true,
    listenCmsUpdate: true,
  });

  const settings = fetchedSettings && fetchedSettings.library_name
    ? fetchedSettings
    : DEFAULT_FOOTER_SETTINGS;

  const officialEmail = settings.contact_email || 'katipunan.library@jrmsu.edu.ph';
  const alternativeEmail = settings.alternate_email || 'jrmsukclibrary@gmail.com';

  const handleCopyText = (key: string, value: string) => {
    if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
      navigator.clipboard.writeText(value).catch(() => {});
    }
    setCopiedField(key);
    window.setTimeout(() => {
      setCopiedField((prev) => (prev === key ? null : prev));
    }, 2000);
  };

  return (
    <>
    <footer className={`bg-navy-dark text-gold-pale border-t-2 border-gold-light/30 pt-16 pb-8 reveal ${isVisible ? 'visible' : ''}`} ref={ref as React.RefObject<HTMLElement>}>
      <div className="max-w-max-width mx-auto px-4 md:px-gutter grid grid-cols-1 md:grid-cols-4 gap-10 mb-12">
        {/* Left column: Logo + tagline */}
        <div className="md:col-span-2">
          <div className="flex items-center gap-4 mb-6">
            <img
              alt="JRMSU Logo"
              className="h-12 w-auto"
              src={assets.logos.jrmsu}
            />
            <div>
              <span className="font-headline-md font-bold text-2xl text-gold-light block leading-tight">
                {settings.library_name.replace(/ Library$/i, '')} Library
              </span>
              <span className="text-[10px] text-gold-light/60 uppercase tracking-[0.1em]">
                {settings.address}
              </span>
            </div>
          </div>
          <p className="text-on-primary-container max-w-sm leading-relaxed opacity-80 text-sm">
            The University Library is the intellectual commons of Jose Rizal Memorial State University, where research, learning, and collaboration come together.
          </p>
        </div>

        {/* Center column: Quick Links */}
        <div>
          <h4 className="text-gold-light font-label-caps mb-6 uppercase tracking-wider text-xs">Quick Links</h4>
          <ul className="space-y-3 font-body-md text-sm">
            <li>
              <Link
                to="/services"
                onMouseEnter={() => prefetchRoute('/services')}
                onFocus={() => prefetchRoute('/services')}
                onClick={() => window.scrollTo({ top: 0, behavior: 'smooth' })}
                className="text-on-primary-container hover:text-gold-pale transition-colors"
              >
                Library Policies
              </Link>
            </li>
            <li>
              <button
                type="button"
                onClick={() => setIsContactModalOpen(true)}
                className="text-on-primary-container hover:text-gold-pale transition-colors bg-transparent border-none p-0 text-left cursor-pointer font-inherit"
              >
                Contact Support
              </button>
            </li>
            <li>
              <button
                type="button"
                onClick={() => window.dispatchEvent(new CustomEvent('open-legal-privacy-modal'))}
                className="text-on-primary-container hover:text-gold-pale transition-colors bg-transparent border-none p-0 text-left cursor-pointer font-inherit"
              >
                Privacy Policy
              </button>
            </li>
            <li><a className="text-on-primary-container hover:text-gold-pale transition-colors" href="https://www.facebook.com/JRMSUkatipunanlibrary" target="_blank" rel="noopener noreferrer">Facebook Page</a></li>
          </ul>
        </div>

        {/* Right column: Contact Us */}
        <div>
          <h4 className="text-gold-light font-label-caps mb-6 uppercase tracking-wider text-xs">Contact Us</h4>
          <ul className="space-y-3 font-body-md text-sm">
            <li>
              <span className="block text-gold-light/60 text-[10px] uppercase tracking-wider">Email</span>
              <a href={`mailto:${settings.contact_email}`} className="text-on-primary-container hover:text-gold-pale transition-colors">
                {settings.contact_email}
              </a>
            </li>
            <li>
              <span className="block text-gold-light/60 text-[10px] uppercase tracking-wider">Alternate Email</span>
              <a href={`mailto:${settings.alternate_email || 'jrmsukclibrary@gmail.com'}`} className="text-on-primary-container hover:text-gold-pale transition-colors">
                {settings.alternate_email || 'jrmsukclibrary@gmail.com'}
              </a>
            </li>
            {settings.phone_number && (
              <li>
                <span className="block text-gold-light/60 text-[10px] uppercase tracking-wider">Phone</span>
                <span className="text-on-primary-container">
                  {settings.phone_number}
                </span>
              </li>
            )}
            <li>
              <span className="block text-gold-light/60 text-[10px] uppercase tracking-wider">Social</span>
              <a href="https://www.facebook.com/JRMSUkatipunanlibrary" target="_blank" rel="noopener noreferrer" className="text-on-primary-container hover:text-gold-pale transition-colors">
                Facebook: JRMSU Katipunan Library
              </a>
            </li>
          </ul>
        </div>
      </div>

      {/* Bottom bar */}
      <div className="max-w-max-width mx-auto px-4 md:px-gutter pt-8 border-t border-gold-light/10 flex flex-col md:flex-row justify-between items-center gap-3 opacity-70">
        <p className="text-sm text-center md:text-left shrink-0">
          <span className="hover:text-gold-light transition-colors text-inherit select-none cursor-default">
            © {new Date().getFullYear()} JRMSU-Katipunan Campus Library. All Rights Reserved.
          </span>
        </p>
        
        <div className="flex flex-col sm:flex-row items-center gap-4 sm:gap-6 text-sm justify-center">
          <a className="hover:text-gold-light transition-colors whitespace-nowrap" href="https://jrmsu.edu.ph/" target="_blank" rel="noopener noreferrer">JRMSU Main</a>
          <a className="hover:text-gold-light transition-colors whitespace-nowrap" href="https://www.gov.ph/" target="_blank" rel="noopener noreferrer">GOV.PH</a>
          <a href="#" onClick={(e) => { e.preventDefault(); setIsTermsOpen(true); }} className="hover:text-gold-light transition-colors cursor-pointer text-center whitespace-nowrap">Data Privacy & Terms</a>
        </div>
      </div>
    </footer>

    {/* Fluid Responsive Contact Support Floating Modal */}
    <DefaultFloatingModalCard
      isOpen={isContactModalOpen}
      onClose={() => setIsContactModalOpen(false)}
      title="Contact Support"
      subtitle="JRMSU Katipunan Campus Library"
      size="md"
      overlayClassName="z-[100]"
    >
      <div className="space-y-4 font-body-md text-sm text-gray-700">
        <p className="text-gray-600 text-xs sm:text-sm leading-relaxed">
          Reach out to our campus librarians through our official email channels or official Facebook page below.
        </p>

        {[
          { key: 'official', label: 'Official Library Email', email: officialEmail },
          { key: 'alternative', label: 'Alternative Email', email: alternativeEmail },
        ].map(({ key, label, email }) => (
          <div
            key={key}
            className="p-4 rounded-xl border border-gray-200 bg-gray-50/80 flex flex-col sm:flex-row sm:items-center justify-between gap-3"
          >
            <div className="min-w-0">
              <span className="inline-block text-[11px] font-bold uppercase tracking-wider text-navy/70 mb-1">
                {label}
              </span>
              <p className="font-semibold text-navy-dark break-all text-sm sm:text-base">
                {email}
              </p>
            </div>
            <div className="flex items-center gap-2 shrink-0 flex-wrap">
              <button
                type="button"
                onClick={() => handleCopyText(key, email)}
                className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg border border-gray-300 bg-white text-gray-700 hover:bg-gray-100 text-xs font-semibold transition-colors cursor-pointer"
                aria-label={`Copy ${label.toLowerCase()}`}
              >
                {copiedField === key ? <Check size={14} className="text-emerald-600" /> : <Copy size={14} />}
                <span>{copiedField === key ? 'Copied' : 'Copy'}</span>
              </button>
              <a
                href={`mailto:${email}`}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-navy-mid text-white hover:bg-navy-dark text-xs font-semibold transition-colors no-underline shadow-xs"
              >
                <Mail size={14} />
                <span>Email Us</span>
              </a>
            </div>
          </div>
        ))}

        {/* Phone (if configured) & Official Facebook Link */}
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          {settings.phone_number && (
            <a
              href={`tel:${settings.phone_number}`}
              className="p-3.5 rounded-xl border border-gray-200 bg-white hover:border-navy/30 hover:bg-gray-50 transition-colors flex items-center gap-3 no-underline text-navy-dark min-w-0"
            >
              <span className="w-9 h-9 rounded-lg bg-navy/10 text-navy flex items-center justify-center shrink-0">
                <Phone size={16} />
              </span>
              <div className="min-w-0">
                <span className="block text-[10px] font-bold uppercase tracking-wider text-gray-500">Phone</span>
                <span className="font-semibold text-xs sm:text-sm truncate block">{settings.phone_number}</span>
              </div>
            </a>
          )}
          <a
            href="https://www.facebook.com/JRMSUkatipunanlibrary"
            target="_blank"
            rel="noopener noreferrer"
            className={`p-3.5 rounded-xl border border-blue-200 bg-blue-50/60 hover:bg-blue-50 transition-colors flex items-center justify-between gap-3 no-underline text-navy-dark min-w-0 ${
              settings.phone_number ? '' : 'sm:col-span-2'
            }`}
          >
            <div className="min-w-0">
              <span className="block text-[10px] font-bold uppercase tracking-wider text-facebook">Alternative Link (Official Facebook)</span>
              <span className="font-semibold text-xs sm:text-sm truncate block">JRMSU Katipunan Campus Library</span>
            </div>
            <ExternalLink size={16} className="text-facebook shrink-0" />
          </a>
        </div>

        <div className="pt-2 flex justify-end border-t border-gray-100">
          <button
            type="button"
            onClick={() => setIsContactModalOpen(false)}
            className="w-full sm:w-auto px-5 py-2 rounded-lg bg-navy-mid text-white hover:bg-navy-dark font-medium text-xs sm:text-sm transition-colors cursor-pointer"
          >
            Close
          </button>
        </div>
      </div>
    </DefaultFloatingModalCard>

    {/* Terms & Conditions Modal */}
    {isTermsOpen && (
      <div className="fixed inset-0 z-[100] flex items-center justify-center bg-black/60 backdrop-blur-sm p-4 animate-modal-overlay" onClick={() => setIsTermsOpen(false)}>
        <div 
          className="bg-white rounded-2xl shadow-2xl max-w-2xl w-full max-h-[80vh] flex flex-col overflow-hidden animate-modal-card"
          onClick={e => e.stopPropagation()}
        >
          <div className="p-6 border-b border-gray-100 flex justify-between items-center bg-gray-50">
            <h3 className="text-xl font-headline-lg font-bold text-navy-dark">Data Privacy & Terms of Conditions</h3>
            <button onClick={() => setIsTermsOpen(false)} className="text-gray-400 hover:text-red-500 transition-colors p-2 rounded-full hover:bg-red-50 cursor-pointer">
              <X size={20} />
            </button>
          </div>
          
          <div className="p-6 overflow-y-auto font-body-md text-sm text-gray-700 space-y-4">
            <p><strong>1. Introduction</strong><br/>Welcome to the JRMSU Katipunan Campus Library online portal. By accessing this website, you agree to comply with the terms and conditions outlined below. These terms are designed to ensure a safe, secure, and respectful environment for all users.</p>
            
            <p><strong>2. Data Privacy (Republic Act No. 10173)</strong><br/>In compliance with the Data Privacy Act of 2012 of the Philippines, any personal data collected through this portal (such as email addresses, student IDs, or names via the Contact and Chatbot features) is strictly confidential. We only use this data for providing library support, account verification, and processing reservations. Your data will never be sold or shared with unauthorized third parties.</p>
            
            <p><strong>3. Acceptable Use Policy</strong><br/>Users are strictly prohibited from attempting to compromise the security of the portal. This includes attempting brute-force logins, attempting to bypass file-upload malware scanners, or sending malicious payloads via the AI Chatbot or Contact Forms.</p>
            
            <p><strong>4. E-Resources & Copyright</strong><br/>Access to the E-Resources catalog is for educational and non-commercial purposes only. Users must respect intellectual property rights. Unauthorized distribution, printing, or replication of digital materials obtained from this portal may result in academic disciplinary action or legal consequences.</p>
            
            <p><strong>5. Analytics & Cookies</strong><br/>We use essential cookies to maintain secure sessions and prevent Cross-Site Request Forgery (CSRF). Non-intrusive local storage is used to cache chatbot histories. By continuing to use the portal, you consent to this standard technical practice.</p>
            
            <p className="pt-4 border-t border-gray-100 text-xs text-gray-400 italic">Last updated: July 2026. For questions, please contact the Library Administrator.</p>
          </div>
          
          <div className="p-4 border-t border-gray-100 bg-gray-50 flex justify-end">
            <button 
              onClick={() => setIsTermsOpen(false)} 
              className="px-6 py-2 bg-navy-mid text-white rounded-lg hover:bg-navy-dark font-medium transition-colors"
            >
              I Understand
            </button>
          </div>
        </div>
      </div>
    )}
    </>
  );
};
