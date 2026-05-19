"use client";

import { Inbox } from "lucide-react";

export default function HowToUse() {
  const steps = [
    {
      title: "1. Register",
      desc: "Create an account and log in.",
    },
    {
      title: "2. Connect Exchange",
      desc: "Enter your API Key, Secret, and Pass",
    },
    {
      title: "3. Choose Strategy",
      desc: "Select a strategy based on your preferences.",
    },
    {
      title: "4. Create Copy Bot",
      desc: "Click to run the automated bot.",
    },
    {
      title: "5. Dashboard",
      desc: "Monitor the bot's performance.",
    },
    {
      title: "6. My Bots",
      desc: "View the bots you are subscribed to.",
    },
    {
      title: "7. Transaction",
      desc: "Check all your transaction history.",
    },
  ];

  return (
    <div className="bg-exchange min-h-content text-white">
      <div className="container mx-auto px-4 py-12">
        <div className="flex flex-col lg:flex-row gap-12 relative">
          
          {/* Left Column - Content */}
          <div className="flex-1">
            <h1 className="text-5xl font-bold mb-4">How to Use</h1>
            <p className="text-gray-300 mb-10 text-lg max-w-2xl">
              This guide provides a clear sequence of steps to help you navigate
              the Cuantum platform efficiently, from connecting your exchange to
              activating and managing your copy bot.
            </p>

            <div className="flex flex-col gap-4">
              {steps.map((step, idx) => (
                <div
                  key={idx}
                  className="bg-[#101F19] border border-[#B6F26F] rounded-xl p-6 transition hover:bg-[#152821]"
                >
                  <h3 className="text-xl font-bold mb-1">{step.title}</h3>
                  <p className="text-gray-300">{step.desc}</p>
                </div>
              ))}
            </div>
          </div>

          {/* Right Column - Sticky Contact Card */}
          <div className="lg:w-[400px] flex-shrink-0">
            <div className="sticky top-24 bg-[#101F19] border border-[#B6F26F] rounded-3xl p-10 flex flex-col items-center text-center">
              <div className="mb-6">
                 {/* Using Inbox icon as a placeholder for the tray icon in design */}
                 <Inbox size={80} className="text-gray-400" strokeWidth={1.5} />
              </div>
              
              <h3 className="text-xl font-bold mb-3">
                Do you have more question?
              </h3>
              
              <p className="text-gray-300 mb-8 leading-relaxed">
                We’re here to help! Reach out to our support team anytime — we’ll
                be happy to guide you through.
              </p>

              <button className="bg-gradient-to-r from-[#B6F26F] to-[#9AE05B] text-[#1a2e25] font-bold py-3 px-8 rounded-full hover:opacity-90 transition w-full max-w-[200px]">
                Contact Us
              </button>
            </div>
          </div>

        </div>
      </div>
    </div>
  );
}
