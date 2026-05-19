"use client";

export default function PartnershipPolicy() {
  return (
    <div className="bg-exchange min-h-screen text-white pt-24 pb-12">
      <div className="container mx-auto px-4 max-w-4xl">
        <h1 className="text-4xl font-bold mb-8 text-[#B6F26F]">Partnership Policy</h1>
        
        <div className="space-y-6 text-gray-300 leading-relaxed">
          <p>Last updated: {new Date().toLocaleDateString()}</p>
          
          <section>
            <h2 className="text-2xl font-bold text-white mb-4">1. Overview</h2>
            <p>
              Cuantum values its partners and aims to build mutually beneficial relationships. This policy outlines the guidelines and expectations for our partnership program.
            </p>
          </section>

          <section>
            <h2 className="text-2xl font-bold text-white mb-4">2. Eligibility</h2>
            <p>
              Partners must demonstrate a commitment to ethical business practices and compliance with relevant laws. We reserve the right to approve or reject partnership applications at our discretion.
            </p>
          </section>

          <section>
            <h2 className="text-2xl font-bold text-white mb-4">3. Commission Structure</h2>
            <p>
              Commissions and rewards are subject to the terms of the specific partnership agreement. Cuantum reserves the right to modify commission structures with prior notice.
            </p>
          </section>
          
          <section>
            <h2 className="text-2xl font-bold text-white mb-4">4. Code of Conduct</h2>
            <p>
              Partners must not engage in misleading marketing or spam. Representation of Cuantum brand must adhere to our brand guidelines.
            </p>
          </section>
        </div>
      </div>
    </div>
  );
}
