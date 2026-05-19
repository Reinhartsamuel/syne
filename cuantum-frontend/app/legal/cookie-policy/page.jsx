"use client";

export default function CookiePolicy() {
  return (
    <div className="bg-exchange min-h-screen text-white pt-24 pb-12">
      <div className="container mx-auto px-4 max-w-4xl">
        <h1 className="text-4xl font-bold mb-8 text-[#B6F26F]">Cookie Policy</h1>
        
        <div className="space-y-6 text-gray-300 leading-relaxed">
          <p>Last updated: {new Date().toLocaleDateString()}</p>
          
          <section>
            <h2 className="text-2xl font-bold text-white mb-4">1. What Are Cookies</h2>
            <p>
              Cookies are small text files that are stored on your device when you visit a website. They help us remember your preferences and improve your experience.
            </p>
          </section>

          <section>
            <h2 className="text-2xl font-bold text-white mb-4">2. How We Use Cookies</h2>
            <p>
              We use cookies to authenticate users, analyze site traffic, and personalize content. We may use both session cookies (which expire when you close your browser) and persistent cookies (which stay on your device).
            </p>
          </section>

          <section>
            <h2 className="text-2xl font-bold text-white mb-4">3. Managing Cookies</h2>
            <p>
              You can control and manage cookies through your browser settings. However, disabling cookies may limit your ability to use certain features of our platform.
            </p>
          </section>
        </div>
      </div>
    </div>
  );
}
