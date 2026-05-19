"use client";

export default function Terms() {
  return (
    <div className="bg-exchange min-h-screen text-white pt-24 pb-12">
      <div className="container mx-auto px-4 max-w-4xl">
        <h1 className="text-4xl font-bold mb-8 text-[#B6F26F]">Terms and Conditions</h1>
        
        <div className="space-y-6 text-gray-300 leading-relaxed">
          <p>Last updated: {new Date().toLocaleDateString()}</p>
          
          <section>
            <h2 className="text-2xl font-bold text-white mb-4">1. Introduction</h2>
            <p>
              Welcome to Cuantum. By accessing or using our website and services, you agree to be bound by these Terms and Conditions.
            </p>
          </section>

          <section>
            <h2 className="text-2xl font-bold text-white mb-4">2. Services</h2>
            <p>
              Cuantum provides automated cryptocurrency trading software. We do not offer financial advice, and you are solely responsible for your trading decisions.
            </p>
          </section>

          <section>
            <h2 className="text-2xl font-bold text-white mb-4">3. User Responsibilities</h2>
            <p>
              You agree to use our services only for lawful purposes. You are responsible for maintaining the confidentiality of your account and API keys.
            </p>
          </section>
          
          <section>
            <h2 className="text-2xl font-bold text-white mb-4">4. Risk Disclosure</h2>
            <p>
              Cryptocurrency trading involves significant risk. You may lose some or all of your invested capital. Do not trade with money you cannot afford to lose.
            </p>
          </section>

           <section>
            <h2 className="text-2xl font-bold text-white mb-4">5. Limitation of Liability</h2>
            <p>
              Cuantum is not liable for any losses incurred due to market volatility, technical failures, or third-party exchange issues.
            </p>
          </section>
        </div>
      </div>
    </div>
  );
}
