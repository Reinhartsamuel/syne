export default function Footer() {
  return (
    <footer className="bg-[#0b1210] text-gray-300 py-12 px-6 border-t border-white/5 relative overflow-hidden">
      <div className="absolute inset-0 bg-grid-pattern opacity-[0.02] bg-repeat pointer-events-none"></div>
      <div className="grid grid-cols-1 gap-10 mx-auto max-w-7xl sm:grid-cols-2 lg:grid-cols-5 relative z-10">
        {/* Logo & Disclaimer */}
        <div className="grid content-center">
          <img src="/images/logo.png" alt="Cuantum" className="h-10 mr-2" />
        </div>

        {/* Platform */}
        <div>
          <h3 className="mb-3 text-sm font-semibold tracking-wide text-white uppercase">
            Platform
          </h3>
          <ul className="space-y-2 text-sm">
            <li>
              <a href="#" className="transition hover:text-white">
                Tradingview
              </a>
            </li>
            <li>
              <a href="#" className="transition hover:text-white">
                Binance
              </a>
            </li>
            <li>
              <a href="#" className="transition hover:text-white">
                Bybit
              </a>
            </li>
            <li>
              <a href="#" className="transition hover:text-white">
                Bitget
              </a>
            </li>
                        <li>
              <a href="#" className="transition hover:text-white">
                OKX
              </a>
            </li>
          </ul>
        </div>

        {/* Company */}
        <div>
          <h3 className="mb-3 text-sm font-semibold tracking-wide text-white uppercase">
            Company
          </h3>
          <ul className="space-y-2 text-sm">
            <li>
              <a href="/company/about" className="transition hover:text-white">
                About Us
              </a>
            </li>
            <li>
              <a href="/faq" className="transition hover:text-white">
                FAQ
              </a>
            </li>
            <li>
              <a href="/docs" className="transition hover:text-white">
                Documentation
              </a>
            </li>
            <li>
              <a href="#" className="transition hover:text-white">
                Announcement
              </a>
            </li>
            <li>
              <a href="/company/partnership-program" className="transition hover:text-white">
                Partnership Program
              </a>
            </li>
            <li>
              <a href="/company/contact" className="transition hover:text-white">
                Contact Us
              </a>
            </li>
          </ul>
        </div>

        {/* Legal */}
        <div>
          <h3 className="mb-3 text-sm font-semibold tracking-wide text-white uppercase">
            Legal
          </h3>
          <ul className="space-y-2 text-sm">
            <li>
              <a href="/legal/terms" className="transition hover:text-white">
                Terms & Conditions
              </a>
            </li>
            <li>
              <a href="/legal/privacy" className="transition hover:text-white">
                Privacy Policy
              </a>
            </li>
            <li>
              <a href="/legal/cookie-policy" className="transition hover:text-white">
                Cookie Policy
              </a>
            </li>
            <li>
              <a href="/legal/partnership-policy" className="transition hover:text-white">
                Partnership Policy
              </a>
            </li>
          </ul>
        </div>

        {/* Stay Connected */}
          <div>
            <h3 className="mb-3 text-sm font-semibold tracking-wide text-white uppercase">
              Stay Connected
            </h3>
            <p className="mb-6 text-sm leading-relaxed">
              Stay connected with us to know more about cryptocurrency.
            </p>
            <div className="flex gap-4">
              {/* X (Twitter) */}
              <a href="https://x.com/cuantumid" target="_blank" rel="noopener noreferrer" className="text-gray-400 hover:text-[#B6F26F] transition-colors duration-300">
                <svg className="w-6 h-6" fill="currentColor" viewBox="0 0 24 24" aria-hidden="true">
                  <path d="M18.244 2.25h3.308l-7.227 8.26 8.502 11.24H16.17l-5.214-6.817L4.99 21.75H1.68l7.73-8.835L1.254 2.25H8.08l4.713 6.231zm-1.161 17.52h1.833L7.084 4.126H5.117z" />
                </svg>
              </a>

              {/* Telegram */}
              <a href="https://t.me/cuantumid" target="_blank" rel="noopener noreferrer" className="text-gray-400 hover:text-[#B6F26F] transition-colors duration-300">
                 <svg className="w-6 h-6" fill="currentColor" viewBox="0 0 24 24" aria-hidden="true">
                    <path d="M22 2L11 13" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"/>
                    <path d="M22 2L15 22L11 13L2 9L22 2Z" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"/>
                 </svg>
              </a>

              {/* Instagram */}
              <a href="https://www.instagram.com/cuantumid/" target="_blank" rel="noopener noreferrer" className="text-gray-400 hover:text-[#B6F26F] transition-colors duration-300">
                 <svg className="w-6 h-6" fill="currentColor" viewBox="0 0 24 24" aria-hidden="true">
                    <path fillRule="evenodd" d="M12.315 2c2.43 0 2.784.013 3.808.06 1.064.049 1.791.218 2.427.465a4.902 4.902 0 011.772 1.153 4.902 4.902 0 011.153 1.772c.247.636.416 1.363.465 2.427.048 1.067.06 1.407.06 4.123v.08c0 2.643-.012 2.987-.06 4.043-.049 1.064-.218 1.791-.465 2.427a4.902 4.902 0 01-1.153 1.772 4.902 4.902 0 01-1.772 1.153c-.636.247-1.363.416-2.427.465-1.067.048-1.407.06-4.123.06h-.08c-2.643 0-2.987-.012-4.043-.06-1.064-.049-1.791-.218-2.427-.465a4.902 4.902 0 01-1.772-1.153 4.902 4.902 0 01-1.153-1.772c-.247-.636-.416-1.363-.465-2.427-.047-1.024-.06-1.379-.06-3.808v-.63c0-2.43.013-2.784.06-3.808.049-1.064.218-1.791.465-2.427a4.902 4.902 0 011.153-1.772A4.902 4.902 0 015.451 2.535c.636-.247 1.363-.416 2.427-.465C8.901 2.013 9.256 2 11.685 2h.63zm-.081 1.802h-.468c-2.456 0-2.784.011-3.807.058-.975.045-1.504.207-1.857.344-.467.182-.8.398-1.15.748-.35.35-.566.683-.748 1.15-.137.353-.3.882-.344 1.857-.047 1.023-.058 1.351-.058 3.807v.468c0 2.456.011 2.784.058 3.807.045.975.207 1.504.344 1.857.182.466.399.8.748 1.15.35.35.683.566 1.15.748.353.137.882.3 1.857.344 1.054.048 1.37.058 4.041.058h.08c2.597 0 2.917-.01 3.96-.058.976-.045 1.505-.207 1.858-.344.466-.182.8-.398 1.15-.748.35-.35.566-.683.748-1.15.137-.353.3-.882.344-1.857.048-1.055.058-1.37.058-4.041v-.08c0-2.597-.01-2.917-.058-3.96-.045-.976-.207-1.505-.344-1.858a3.097 3.097 0 00-.748-1.15 3.098 3.098 0 00-1.15-.748c-.353-.137-.882-.3-1.857-.344-1.023-.047-1.351-.058-3.807-.058zM12 6.865a5.135 5.135 0 110 10.27 5.135 5.135 0 010-10.27zm0 1.802a3.333 3.333 0 100 6.666 3.333 3.333 0 000-6.666zm5.338-3.205a1.2 1.2 0 110 2.4 1.2 1.2 0 010-2.4z" clipRule="evenodd" />
                 </svg>
              </a>

              {/* Discord */}
              <a href="https://discord.gg/cuantum" target="_blank" rel="noopener noreferrer" className="text-gray-400 hover:text-[#B6F26F] transition-colors duration-300">
                <svg className="w-6 h-6" fill="currentColor" viewBox="0 0 24 24" aria-hidden="true">
                  <path fillRule="evenodd" d="M20.317 4.3698a19.7913 19.7913 0 00-4.8851-1.5152.0741.0741 0 00-.0785.0371c-.211.3753-.4447.8648-.6083 1.2495-1.8447-.2762-3.68-.2762-5.4868 0-.1636-.3933-.4058-.8742-.6177-1.2495a.077.077 0 00-.0785-.037 19.7363 19.7363 0 00-4.8852 1.515.0699.0699 0 00-.0321.0277C.5334 9.0458-.319 13.5799.0992 18.0578a.0824.0824 0 00.0312.0561c2.0528 1.5076 4.0413 2.4228 5.9929 3.0294a.0777.0777 0 00.0842-.0276c.4616-.6304.8731-1.2952 1.226-1.9942a.076.076 0 00-.0416-.1057c-.6528-.2476-1.2743-.5495-1.8722-.8923a.077.077 0 01-.0076-.1277c.1258-.0943.2517-.1923.3718-.2914a.0743.0743 0 01.0776-.0105c3.9278 1.7933 8.18 1.7933 12.0614 0a.0739.0739 0 01.0785.0095c.1202.099.246.1981.3728.2924a.077.077 0 01-.0066.1276 12.2986 12.2986 0 01-1.873.8914.0766.0766 0 00-.0407.1067c.3604.698.7719 1.3628 1.225 1.9932a.076.076 0 00.0842.0286c1.961-.6067 3.9495-1.5219 6.0023-3.0294a.077.077 0 00.0313-.0552c.5004-5.177-.8382-9.6739-3.5485-13.6604a.061.061 0 00-.0312-.0286zM8.02 15.3312c-1.1825 0-2.1569-1.0857-2.1569-2.419 0-1.3332.9555-2.4189 2.157-2.4189 1.2108 0 2.1757 1.0952 2.1568 2.419 0 1.3332-.946 2.419-2.1568 2.419zm7.9748 0c-1.1825 0-2.1569-1.0857-2.1569-2.419 0-1.3332.9554-2.4189 2.1569-2.4189 1.2108 0 2.1757 1.0952 2.1568 2.419 0 1.3332-.946 2.419-2.1568 2.419z" clipRule="evenodd" />
                </svg>
              </a>
            </div>
          </div>

          <div className="lg:col-span-3">
            <p className="text-sm leading-relaxed">
              Cuantum provides software only. Any references to trading, exchange, transfer, or wallet services, etc. are references to services provided by third-party service providers.
            </p>
            <p className="mt-4 text-sm text-gray-500">@ 2026</p>
          </div>

      </div>

      {/* Divider line for mobile */}
      <div className="pt-6 mt-10 text-sm text-center text-gray-500 border-t border-gray-800 lg:hidden">
        <p>© 2026 Cuantum. All rights reserved.</p>
      </div>
    </footer>
  );
}
