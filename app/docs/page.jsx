"use client";

import { useState, useEffect } from "react";
import { 
  Book, 
  Menu, 
  X, 
  ChevronRight, 
  LayoutDashboard, 
  ArrowRightLeft, 
  Bot, 
  Wallet, 
  LineChart, 
  CreditCard,
  ShieldCheck,
  Zap,
  Key,
  Smartphone,
  Monitor
} from "lucide-react";

// --- Sub-components for API Tutorial ---

const ApiTutorialContent = () => {
  const [activeTab, setActiveTab] = useState("binance");
  const [device, setDevice] = useState("desktop"); // desktop | mobile

  const exchanges = [
    { id: "binance", name: "Binance", logo: "/images/logo-binance.png", color: "#F0B90B" },
    { id: "bybit", name: "Bybit", logo: "/images/logo-bybit.png", color: "#FE9D00" },
    { id: "okx", name: "OKX", logo: "/images/logo-okx.png", color: "#FFFFFF" },
    { id: "bitget", name: "Bitget", logo: "/images/logo-bitget.png", color: "#00F0FF" },
  ];

  const steps = {
    binance: {
      desktop: [
        {
          title: "Log In & Navigate",
          text: "Log in to your Binance account. Click the **Profile Icon** in the top-right corner and select **API Management** from the dropdown menu.",
          imgPlaceholder: "User Menu > API Management",
          image: "/images/docs/binance-step-1.png"
        },
        {
          title: "Create API Key",
          text: "Click **Create API**. Select **System Generated**. Give your key a label (e.g., 'Cuantum Bot') and complete the security verification (2FA).",
          imgPlaceholder: "Label: Cuantum Bot > Next",
          image: "/images/docs/binance-step-2.png"
        },
        {
          title: "Configure Permissions",
          text: "Once created, click **Edit Restrictions**. Enable **Enable Futures** and **Enable Spot & Margin Trading**. \n\n⚠️ **DO NOT enable Withdrawals.**",
          imgPlaceholder: "Checkbox: Enable Futures, Enable Spot & Margin",
          image: "/images/docs/binance-step-3.png"
        },
        {
          title: "Copy Keys",
          text: "Copy your **API Key** and **Secret Key** immediately. The Secret Key will not be shown again. Paste them into Cuantum.",
          imgPlaceholder: "Copy API Key & Secret Key",
          image: "/images/docs/binance-step-4.png"
        }
      ],
      mobile: [
        {
          title: "Open App & Menu",
          text: "Open the Binance App. Tap the **Binance Icon** (top-left) or **More** on the home screen.",
          imgPlaceholder: "App Home > More Services",
          image: "/images/docs/binance-mobile-1.png"
        },
        {
          title: "Find API Management",
          text: "Scroll down to the bottom of the services list to find **API Management**.",
          imgPlaceholder: "Service List > API Management",
          image: "/images/docs/binance-mobile-2.png"
        },
        {
          title: "Create & Verify",
          text: "Tap **Create API**. Enter a label and complete 2FA verification.",
          imgPlaceholder: "Create API Button",
          image: "/images/docs/binance-mobile-3.png"
        },
        {
          title: "Permissions",
          text: "Tap **Edit**. Check **Enable Futures**. \n\nNote: You may need to access the desktop version to fully configure permissions if the app options are limited.",
          imgPlaceholder: "Edit Restrictions > Save",
          image: "/images/docs/binance-mobile-4.png"
        }
      ]
    },
    bybit: {
      desktop: [
        {
          title: "Profile & Security",
          text: "Log in to Bybit. Hover over the **Profile Icon** and select **API**.",
          imgPlaceholder: "Profile > API",
          image: "/images/docs/bybit-step-1.png"
        },
        {
          title: "Create New Key",
          text: "Click **Create New Key**. Select **System-generated API Keys**.",
          imgPlaceholder: "Button: Create New Key",
          image: "/images/docs/bybit-step-2.png"
        },
        {
          title: "Set Permissions",
          text: "Select **Connect to Third-Party Applications** > **Cuantum** (if available) or simply select **API Transaction**.\n\nSet permissions to **Read-Write**. Check **Orders** and **Positions** under Unified Trading.",
          imgPlaceholder: "Permissions: Orders, Positions",
          image: "/images/docs/bybit-step-3.png"
        },
        {
          title: "Submit & Copy",
          text: "Click **Submit**, enter your 2FA code, and copy your keys.",
          imgPlaceholder: "Copy Keys Dialog",
          image: "/images/docs/bybit-step-4.png"
        }
      ],
      mobile: [
        {
          title: "Note on Bybit App",
          text: "Bybit currently **does not support** creating API keys directly through the mobile app. Please use a mobile browser or desktop computer to generate your keys.",
          imgPlaceholder: "Use Desktop/Web Browser",
          image: "/images/docs/bybit-mobile-1.png"
        }
      ]
    },
    okx: {
      desktop: [
        {
          title: "Navigate to API",
          text: "Log in to OKX. Go to **Profile Icon** > **API**.",
          imgPlaceholder: "Menu > API",
          image: "/images/docs/okx-step-1.png"
        },
        {
          title: "Create V5 Key",
          text: "Click **Create V5 API Key**. Enter a label and a **Passphrase** (remember this, you will need it for Cuantum).",
          imgPlaceholder: "Form: Label, Passphrase",
          image: "/images/docs/okx-step-2.png"
        },
        {
          title: "Permissions",
          text: "Check **Trade** permission. You can leave IP restrictions blank or whitelist your IP for extra security.",
          imgPlaceholder: "Permissions: Trade",
          image: "/images/docs/okx-step-3.png"
        },
        {
          title: "Confirm",
          text: "Enter 2FA codes and click Confirm. Copy your API Key and Secret Key.",
          imgPlaceholder: "Success Screen",
          image: "/images/docs/okx-step-4.png"
        }
      ],
      mobile: [
        {
          title: "Profile Menu",
          text: "Open OKX App. Tap the **Menu Icon** (top-left) > **Profile/Settings**.",
          imgPlaceholder: "App Menu > Settings",
          image: "/images/docs/okx-mobile-1.png"
        },
        {
          title: "API Keys",
          text: "Tap **API Keys** > **Create API Key**.",
          imgPlaceholder: "API Keys Section",
          image: "/images/docs/okx-mobile-2.png"
        },
        {
          title: "Setup",
          text: "Enter Label, Passphrase, and select **Trade** permission. Tap Confirm.",
          imgPlaceholder: "Create Key Form",
          image: "/images/docs/okx-mobile-3.png"
        }
      ]
    },
    bitget: {
      desktop: [
        {
          title: "Log In & Navigate",
          text: "Log into your Bitget account. Click the **Profile Icon** in the top-right corner and select **API Management**.",
          imgPlaceholder: "Profile > API Management",
          image: "/images/docs/bitget-step-1.png"
        },
        {
          title: "Create API Key",
          text: "Click **Create API**. Select **System-generated API Key**.",
          imgPlaceholder: "Button: Create API Key",
          image: "/images/docs/bitget-step-2.png"
        },
        {
          title: "Name & Passphrase",
          text: "Enter a **Note** (Name) for your key. Create a **Passphrase** and remember it—you will need it to connect Bitget to Cuantum.",
          imgPlaceholder: "Note & Passphrase",
          image: "/images/docs/bitget-step-3.png"
        },
        {
          title: "Permissions",
          text: "Choose **Read-write**. Enable **Futures** permissions (**Orders** and **Holdings**).\n\nNote: Cuantum supports only Futures market for now.",
          imgPlaceholder: "Permissions: Futures (Orders, Holdings)",
          image: "/images/docs/bitget-step-4.png"
        },
        {
          title: "IP Whitelist (Optional)",
          text: "Enter IP whitelist addresses if you have them, or leave blank for unrestricted access. Click **Next**.",
          imgPlaceholder: "IP Whitelist",
          image: "/images/docs/bitget-step-5.png"
        },
        {
          title: "Verification & Save",
          text: "Enter your verification codes and click **Confirm**. Copy your **API Key** and **Secret Key** immediately.",
          imgPlaceholder: "Copy Keys",
          image: "/images/docs/bitget-step-6.png"
        }
      ],
      mobile: [
        {
          title: "Profile Settings",
          text: "Open Bitget App. Tap the **Profile Icon** (top-left).",
          imgPlaceholder: "Profile Icon",
          image: "/images/docs/bitget-mobile-1.png"
        },
        {
          title: "Security & API",
          text: "Tap **Security** or look for **API Management** directly in the menu.",
          imgPlaceholder: "Menu Item: API",
          image: "/images/docs/bitget-mobile-2.png"
        },
        {
          title: "Create & Permissions",
          text: "Follow the prompts to create a key. Select **Read-write** and enable **Futures** (Orders/Holdings). Set a **Passphrase**.",
          imgPlaceholder: "Futures Permissions",
          image: "/images/docs/bitget-mobile-3.png"
        }
      ]
    }
  };

  const activeSteps = steps[activeTab][device] || [];

  return (
    <div className="space-y-8">
      <div className="flex flex-col md:flex-row md:items-center justify-between gap-4">
        <h2 className="text-3xl font-bold text-white">How to Get API Keys</h2>
        
        {/* Device Toggles */}
        <div className="flex bg-[#15211A] p-1 rounded-lg border border-white/10 self-start md:self-auto">
          <button
            onClick={() => setDevice("desktop")}
            className={`flex items-center gap-2 px-4 py-2 rounded-md text-sm font-medium transition-all ${
              device === "desktop" ? "bg-[#B6F26F] text-black shadow-lg" : "text-gray-400 hover:text-white"
            }`}
          >
            <Monitor size={16} />
            Desktop
          </button>
          <button
            onClick={() => setDevice("mobile")}
            className={`flex items-center gap-2 px-4 py-2 rounded-md text-sm font-medium transition-all ${
              device === "mobile" ? "bg-[#B6F26F] text-black shadow-lg" : "text-gray-400 hover:text-white"
            }`}
          >
            <Smartphone size={16} />
            Mobile App
          </button>
        </div>
      </div>

      <p className="text-gray-300">
        Follow these step-by-step instructions to generate API keys for your preferred exchange. 
        You will need these keys to connect Cuantum to your funds.
      </p>

      {/* Exchange Tabs */}
      <div className="grid grid-cols-2 md:grid-cols-4 gap-4">
        {exchanges.map((ex) => (
          <button
            key={ex.id}
            onClick={() => setActiveTab(ex.id)}
            className={`
              relative flex flex-col items-center gap-3 p-4 rounded-xl border transition-all overflow-hidden
              ${activeTab === ex.id 
                ? "bg-[#15211A] border-[#B6F26F] ring-1 ring-[#B6F26F]/50" 
                : "bg-[#0B120F] border-white/10 hover:border-white/20 hover:bg-[#15211A]/50"}
            `}
          >
            <div className="w-10 h-10 rounded-full bg-white/10 p-2 flex items-center justify-center">
              {/* Fallback for missing images */}
              <img 
                src={ex.logo} 
                alt={ex.name} 
                className="w-full h-full object-contain"
                onError={(e) => {e.target.style.display='none'; e.target.parentElement.innerText = ex.name[0];}} 
              />
            </div>
            <span className={`font-semibold ${activeTab === ex.id ? "text-white" : "text-gray-400"}`}>
              {ex.name}
            </span>
            {activeTab === ex.id && (
              <div className="absolute bottom-0 left-0 right-0 h-1 bg-[#B6F26F]" />
            )}
          </button>
        ))}
      </div>

      {/* Steps Content */}
      <div className="bg-[#15211A] border border-white/5 rounded-2xl p-6 md:p-8 animate-in fade-in zoom-in-95 duration-300">
        <div className="flex items-center gap-3 mb-8 pb-4 border-b border-white/10">
          <img 
            src={exchanges.find(e => e.id === activeTab)?.logo} 
            alt="Logo" 
            className="w-8 h-8 object-contain"
            onError={(e) => {e.target.style.display='none'}}
          />
          <h3 className="text-xl font-bold text-white">
            {exchanges.find(e => e.id === activeTab)?.name} {device === "desktop" ? "Web" : "App"} Guide
          </h3>
        </div>

        <div className="space-y-8">
          {activeSteps.map((step, idx) => (
            <div key={idx} className="relative pl-8 md:pl-0">
              {/* Timeline line for mobile */}
              <div className="md:hidden absolute left-3 top-3 bottom-0 w-0.5 bg-white/10" />
              
              <div className="grid md:grid-cols-[1fr,300px] gap-6">
                <div>
                  <div className="flex items-center gap-3 mb-3">
                    <div className="flex-shrink-0 w-6 h-6 rounded-full bg-[#B6F26F] text-black font-bold text-xs flex items-center justify-center z-10">
                      {idx + 1}
                    </div>
                    <h4 className="text-lg font-bold text-white">{step.title}</h4>
                  </div>
                  <p className="text-gray-300 leading-relaxed whitespace-pre-line pl-9 md:pl-0">
                    {step.text}
                  </p>
                </div>
                
                {/* Visual Placeholder / Screenshot Area */}
                <div className="hidden md:flex flex-col justify-center">
                  <div className="bg-[#0B120F] border border-dashed border-white/20 rounded-lg overflow-hidden flex flex-col items-center justify-center min-h-[120px] text-center group hover:border-[#B6F26F]/50 transition-colors relative">
                    {step.image && (
                      <img 
                        src={step.image} 
                        alt={step.title}
                        className="w-full h-auto object-contain max-h-[300px]"
                        onError={(e) => {
                          e.currentTarget.style.display = 'none';
                          // Show the placeholder content sibling
                          const placeholder = e.currentTarget.nextElementSibling;
                          if (placeholder) placeholder.style.display = 'flex';
                        }}
                      />
                    )}
                    
                    {/* Placeholder content - shown if no image or image fails to load */}
                    <div 
                      className={`${step.image ? 'hidden' : 'flex'} flex-col items-center justify-center w-full h-full p-4`}
                    >
                      <div className="text-gray-500 text-xs uppercase tracking-wider mb-2 font-semibold">Visual Reference</div>
                      <div className="bg-[#1A2C24] px-3 py-2 rounded text-[#B6F26F] text-sm font-mono border border-[#B6F26F]/20">
                        {step.imgPlaceholder}
                      </div>
                    </div>
                  </div>
                </div>
              </div>
            </div>
          ))}
        </div>

        <div className="mt-8 pt-6 border-t border-white/10">
          <div className="bg-blue-500/10 border border-blue-500/20 rounded-lg p-4 flex gap-3">
            <div className="text-blue-400 mt-1"><Zap size={18} /></div>
            <div className="text-sm text-gray-300">
              <strong className="text-blue-400 block mb-1">Pro Tip</strong>
              After creating your keys, immediately test the connection in Cuantum before closing the exchange tab. 
              Some exchanges hide the Secret Key forever after you leave the page.
            </div>
          </div>
        </div>
      </div>
    </div>
  );
};

export default function Docs() {
  const [activeSection, setActiveSection] = useState("intro");
  const [isSidebarOpen, setIsSidebarOpen] = useState(false);

  // Close sidebar on section click (mobile)
  const handleSectionClick = (id) => {
    setActiveSection(id);
    setIsSidebarOpen(false);
    window.scrollTo({ top: 0, behavior: "smooth" });
  };

  const docsData = [
    {
      category: "Overview",
      items: [
        {
          id: "intro",
          title: "Introduction",
          icon: <Book size={18} />,
          content: (
            <div className="space-y-6">
              <h1 className="text-4xl font-bold text-white mb-4">Welcome to Cuantum Docs</h1>
              <p className="text-lg text-gray-300 leading-relaxed">
                Cuantum is a premier automated crypto trading platform designed to simplify algorithmic trading for everyone. 
                Whether you are a beginner looking to copy successful strategies or an expert managing multiple bots, 
                Cuantum provides the tools you need to succeed in the volatile crypto market.
              </p>
              
              <div className="grid grid-cols-1 md:grid-cols-2 gap-6 mt-8">
                <div className="bg-[#15211A] p-6 rounded-xl border border-white/5">
                  <h3 className="text-xl font-bold text-[#B6F26F] mb-2">Automated Trading</h3>
                  <p className="text-gray-400">Run sophisticated trading strategies 24/7 without manual intervention.</p>
                </div>
                <div className="bg-[#15211A] p-6 rounded-xl border border-white/5">
                  <h3 className="text-xl font-bold text-[#B6F26F] mb-2">Copy Trading</h3>
                  <p className="text-gray-400">Follow proven strategies from top traders and replicate their success instantly.</p>
                </div>
                <div className="bg-[#15211A] p-6 rounded-xl border border-white/5">
                  <h3 className="text-xl font-bold text-[#B6F26F] mb-2">Multi-Exchange Support</h3>
                  <p className="text-gray-400">Seamlessly connect and trade across Binance, Bybit, Bitget, and OKX.</p>
                </div>
                <div className="bg-[#15211A] p-6 rounded-xl border border-white/5">
                  <h3 className="text-xl font-bold text-[#B6F26F] mb-2">Real-time Analytics</h3>
                  <p className="text-gray-400">Track your PnL, win rates, and portfolio performance in real-time.</p>
                </div>
              </div>
            </div>
          )
        }
      ]
    },
    {
      category: "Getting Started",
      items: [
        {
          id: "registration",
          title: "Registration & Login",
          icon: <ShieldCheck size={18} />,
          content: (
            <div className="space-y-6">
              <h2 className="text-3xl font-bold text-white mb-4">Registration & Login</h2>
              <p className="text-gray-300">
                Getting started with Cuantum is quick and secure. Follow these steps to create your account and access the platform.
              </p>
              
              <div className="space-y-4 mt-4">
                <div className="bg-[#15211A] p-6 rounded-xl border-l-4 border-[#B6F26F]">
                  <h3 className="text-lg font-bold text-white mb-2">1. Sign Up</h3>
                  <p className="text-gray-400">
                    Navigate to the <span className="text-[#B6F26F]">Register</span> page. Enter your email, create a secure password, 
                    and input a referral code if you have one.
                  </p>
                </div>
                
                <div className="bg-[#15211A] p-6 rounded-xl border-l-4 border-[#B6F26F]">
                  <h3 className="text-lg font-bold text-white mb-2">2. Login</h3>
                  <p className="text-gray-400">
                    Use your credentials to log in. Once authenticated, you will have access to the full dashboard and trading features.
                  </p>
                </div>
              </div>
            </div>
          )
        },
        {
          id: "api-tutorial",
          title: "API Key Tutorial",
          icon: <Key size={18} />,
          content: <ApiTutorialContent />
        },
        {
          id: "exchange-requirements",
          title: "Exchange Requirements",
          icon: <CreditCard size={18} />,
          content: (
            <div className="space-y-6">
              <h2 className="text-3xl font-bold text-white mb-4">Exchange Requirements</h2>
              <p className="text-gray-300">
                To execute trades successfully, your bots must meet the <strong>Minimum Notional Value</strong> requirements enforced by each exchange.
              </p>

              <div className="bg-[#15211A] p-6 rounded-xl border border-white/5 mt-4">
                <h3 className="text-xl font-bold text-white mb-4">What is Notional Value?</h3>
                <p className="text-gray-300 mb-4 leading-relaxed">
                  <strong>Notional Value</strong> represents the total size of your position, including leverage. It is calculated using the formula:
                </p>
                <div className="bg-black/30 p-4 rounded-lg border border-white/10 text-center mb-6 font-mono text-[#B6F26F]">
                  Notional Value = Your Margin (Capital) × Leverage
                </div>
                <p className="text-gray-400 text-sm mb-6">
                  For example, if you invest <strong>$10</strong> of your own capital with <strong>10x Leverage</strong>, your Notional Value is <strong>$100</strong> ($10 × 10).
                </p>

                <h3 className="text-xl font-bold text-white mb-4">Minimum Capital Requirements</h3>
                <p className="text-gray-400 mb-6">
                  Since exchanges enforce a minimum Notional Value, the amount of capital you need depends on the leverage you use. Higher leverage requires less upfront capital to meet the minimum size.
                </p>

                <div className="overflow-x-auto">
                  <table className="w-full text-left border-collapse">
                    <thead>
                      <tr className="border-b border-white/10 text-sm">
                        <th className="py-3 px-4 text-[#B6F26F] font-semibold w-1/4">Exchange</th>
                        <th className="py-3 px-4 text-[#B6F26F] font-semibold w-1/4">Min. Notional</th>
                        <th className="py-3 px-4 text-white font-semibold">Min Capital @ 5x</th>
                        <th className="py-3 px-4 text-white font-semibold">Min Capital @ 10x</th>
                        <th className="py-3 px-4 text-white font-semibold">Min Capital @ 20x</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-white/5 text-sm">
                      <tr>
                        <td className="py-3 px-4 text-white font-medium">Binance Futures</td>
                        <td className="py-3 px-4 text-[#B6F26F] font-mono">$100</td>
                        <td className="py-3 px-4 text-gray-300">$20.00</td>
                        <td className="py-3 px-4 text-gray-300">$10.00</td>
                        <td className="py-3 px-4 text-gray-300">$5.00</td>
                      </tr>
                      <tr>
                        <td className="py-3 px-4 text-white font-medium">Bybit</td>
                        <td className="py-3 px-4 text-[#B6F26F] font-mono">$20</td>
                        <td className="py-3 px-4 text-gray-300">$4.00</td>
                        <td className="py-3 px-4 text-gray-300">$2.00</td>
                        <td className="py-3 px-4 text-gray-300">$1.00</td>
                      </tr>
                      <tr>
                        <td className="py-3 px-4 text-white font-medium">OKX</td>
                        <td className="py-3 px-4 text-[#B6F26F] font-mono">$10</td>
                        <td className="py-3 px-4 text-gray-300">$2.00</td>
                        <td className="py-3 px-4 text-gray-300">$1.00</td>
                        <td className="py-3 px-4 text-gray-300">$0.50</td>
                      </tr>
                      <tr>
                        <td className="py-3 px-4 text-white font-medium">Bitget</td>
                        <td className="py-3 px-4 text-[#B6F26F] font-mono">$5</td>
                        <td className="py-3 px-4 text-gray-300">$1.00</td>
                        <td className="py-3 px-4 text-gray-300">$0.50</td>
                        <td className="py-3 px-4 text-gray-300">$0.25</td>
                      </tr>
                    </tbody>
                  </table>
                </div>
                
                <div className="mt-6 text-sm text-yellow-500/80 bg-yellow-900/10 p-4 rounded border border-yellow-900/30">
                  <strong>Important:</strong> If your calculated position size (Capital × Leverage) is below the "Min. Notional" for your exchange, the order will fail. Always ensure your bot settings meet these thresholds.
                </div>
              </div>
            </div>
          )
        },
        {
          id: "connect-exchange",
          title: "Connect Exchange",
          icon: <Zap size={18} />,
          content: (
            <div className="space-y-6">
              <h2 className="text-3xl font-bold text-white mb-4">Connecting Your Exchange</h2>
              <p className="text-gray-300">
                To start trading, you must connect your crypto exchange account via API keys. 
                Cuantum supports Binance, Bybit, Bitget, and OKX.
              </p>

              <div className="bg-yellow-900/20 border border-yellow-600/50 p-4 rounded-lg text-yellow-200 text-sm">
                <strong>Security Note:</strong> We only require <strong>Trade</strong> permissions. 
                Never enable "Withdrawal" permissions on your API keys.
              </div>

              <h3 className="text-2xl font-bold text-white mt-8 mb-4">Step-by-Step Guide</h3>
              <ol className="list-decimal list-inside space-y-4 text-gray-300">
                <li className="pl-2">Go to the <span className="text-[#B6F26F]">Exchange</span> page in the dashboard.</li>
                <li className="pl-2">Select your exchange (e.g., Binance, Bybit).</li>
                <li className="pl-2">Enter your <strong>API Key</strong>, <strong>Secret Key</strong>, and <strong>Passphrase</strong> (if applicable).</li>
                <li className="pl-2">Click <strong>Connect Exchange</strong>.</li>
              </ol>

              <p className="text-gray-400 mt-4">
                If you don't have an account, use the provided links on the Exchange page to sign up and get started.
              </p>
            </div>
          )
        }
      ]
    },
    {
      category: "Platform Features",
      items: [
        {
          id: "dashboard",
          title: "Dashboard",
          icon: <LayoutDashboard size={18} />,
          content: (
            <div className="space-y-6">
              <h2 className="text-3xl font-bold text-white mb-4">Dashboard</h2>
              <p className="text-gray-300">
                The Dashboard is your command center. It provides a comprehensive overview of your trading activities and account status.
              </p>
              
              <ul className="grid gap-4 mt-4">
                <li className="bg-[#15211A] p-4 rounded-lg flex items-start gap-3">
                  <div className="mt-1 text-[#B6F26F]"><ChevronRight size={16} /></div>
                  <div>
                    <strong className="text-white block">Portfolio Overview</strong>
                    <span className="text-gray-400 text-sm">View total balance and PnL across all connected exchanges.</span>
                  </div>
                </li>
                <li className="bg-[#15211A] p-4 rounded-lg flex items-start gap-3">
                  <div className="mt-1 text-[#B6F26F]"><ChevronRight size={16} /></div>
                  <div>
                    <strong className="text-white block">Active Strategies</strong>
                    <span className="text-gray-400 text-sm">Quickly see which strategies are currently running.</span>
                  </div>
                </li>
                <li className="bg-[#15211A] p-4 rounded-lg flex items-start gap-3">
                  <div className="mt-1 text-[#B6F26F]"><ChevronRight size={16} /></div>
                  <div>
                    <strong className="text-white block">Referral Stats</strong>
                    <span className="text-gray-400 text-sm">Track your referral earnings and network growth.</span>
                  </div>
                </li>
              </ul>
            </div>
          )
        },
        {
          id: "strategies",
          title: "Strategies",
          icon: <LineChart size={18} />,
          content: (
            <div className="space-y-6">
              <h2 className="text-3xl font-bold text-white mb-4">Strategies</h2>
              <p className="text-gray-300">
                Explore a marketplace of automated trading strategies. Each strategy is designed with specific risk parameters and trading goals.
              </p>
              
              <h3 className="text-2xl font-bold text-white mt-6 mb-3">Choosing a Strategy</h3>
              <p className="text-gray-300">
                On the <span className="text-[#B6F26F]">Strategies</span> page, you can view detailed performance metrics for each strategy:
              </p>
              <ul className="list-disc list-inside space-y-2 text-gray-300 ml-4">
                <li><strong>ROI (Return on Investment):</strong> Historical profitability percentage.</li>
                <li><strong>Win Rate:</strong> The percentage of profitable trades.</li>
                <li><strong>Drawdown:</strong> Maximum observed loss from a peak.</li>
                <li><strong>Followers:</strong> Number of users currently running this strategy.</li>
              </ul>
            </div>
          )
        },
        {
          id: "bots",
          title: "My Bots",
          icon: <Bot size={18} />,
          content: (
            <div className="space-y-6">
              <h2 className="text-3xl font-bold text-white mb-4">My Bots</h2>
              <p className="text-gray-300">
                The <strong>My Bots</strong> page allows you to manage your active trading instances.
              </p>
              
              <div className="bg-[#15211A] p-6 rounded-xl border border-white/5 mt-4">
                <h3 className="text-xl font-bold text-white mb-3">Managing Bots</h3>
                <p className="text-gray-400 mb-4">
                  For each active bot, you can:
                </p>
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
                  <div className="bg-black/20 p-3 rounded text-center">
                    <span className="text-red-400 font-bold block mb-1">Stop</span>
                    <span className="text-xs text-gray-500">Halt trading immediately</span>
                  </div>
                  <div className="bg-black/20 p-3 rounded text-center">
                    <span className="text-blue-400 font-bold block mb-1">Adjust</span>
                    <span className="text-xs text-gray-500">Modify margin/leverage</span>
                  </div>
                  <div className="bg-black/20 p-3 rounded text-center">
                    <span className="text-green-400 font-bold block mb-1">Monitor</span>
                    <span className="text-xs text-gray-500">View real-time logs</span>
                  </div>
                </div>
              </div>
            </div>
          )
        },
        {
          id: "transactions",
          title: "Transactions",
          icon: <ArrowRightLeft size={18} />,
          content: (
            <div className="space-y-6">
              <h2 className="text-3xl font-bold text-white mb-4">Transactions</h2>
              <p className="text-gray-300">
                Keep a transparent record of every trade executed by your bots.
              </p>
              <p className="text-gray-300">
                The Transactions page lists all buy and sell orders, including:
              </p>
              <ul className="list-disc list-inside space-y-2 text-gray-300 ml-4">
                <li>Symbol (e.g., BTC/USDT)</li>
                <li>Side (Long/Short)</li>
                <li>Entry & Exit Prices</li>
                <li>Realized PnL</li>
                <li>Timestamp</li>
              </ul>
            </div>
          )
        },
        {
          id: "wallet",
          title: "Wallet & Balances",
          icon: <Wallet size={18} />,
          content: (
            <div className="space-y-6">
              <h2 className="text-3xl font-bold text-white mb-4">Wallet & Balances</h2>
              <p className="text-gray-300">
                View your current asset distribution across all connected exchanges.
              </p>
              <p className="text-gray-300">
                This page syncs directly with your exchange accounts to show your available USDT balance and other assets held in your futures or spot wallets.
              </p>
            </div>
          )
        }
      ]
    }
  ];

  const activeContent = docsData.flatMap(cat => cat.items).find(item => item.id === activeSection);

  return (
    <div className="bg-[#0B120F] min-h-screen text-white flex flex-col md:flex-row">
      {/* Mobile Header */}
      <div className="md:hidden flex items-center justify-between p-4 bg-[#101F19] border-b border-white/10 sticky top-0 z-50">
        <span className="font-bold text-xl">Documentation</span>
        <button onClick={() => setIsSidebarOpen(!isSidebarOpen)} className="text-[#B6F26F]">
          {isSidebarOpen ? <X size={24} /> : <Menu size={24} />}
        </button>
      </div>

      {/* Sidebar */}
      <aside 
        className={`
          fixed inset-y-0 left-0 z-40 w-72 bg-[#101F19] border-r border-white/10 transform transition-transform duration-300 ease-in-out md:translate-x-0 md:static md:h-screen md:sticky md:top-0 overflow-y-auto
          ${isSidebarOpen ? "translate-x-0" : "-translate-x-full"}
        `}
      >
        <div className="p-6">
          <div className="flex items-center gap-2 mb-8 text-[#B6F26F]">
            <Book size={24} />
            <span className="text-2xl font-bold tracking-tight">Docs</span>
          </div>

          <nav className="space-y-8">
            {docsData.map((section, idx) => (
              <div key={idx}>
                <h4 className="text-xs font-semibold text-gray-500 uppercase tracking-wider mb-3 pl-2">
                  {section.category}
                </h4>
                <ul className="space-y-1">
                  {section.items.map((item) => (
                    <li key={item.id}>
                      <button
                        onClick={() => handleSectionClick(item.id)}
                        className={`
                          w-full flex items-center gap-3 px-3 py-2 rounded-lg text-sm font-medium transition-colors
                          ${activeSection === item.id 
                            ? "bg-[#B6F26F]/10 text-[#B6F26F]" 
                            : "text-gray-400 hover:text-white hover:bg-white/5"}
                        `}
                      >
                        {item.icon}
                        {item.title}
                      </button>
                    </li>
                  ))}
                </ul>
              </div>
            ))}
          </nav>
        </div>
      </aside>

      {/* Main Content */}
      <main className="flex-1 min-w-0 bg-[#0B120F] pt-20">
        <div className="max-w-4xl mx-auto px-6 pb-20">
          {/* Breadcrumb */}
          <div className="flex items-center gap-2 text-sm text-gray-500 mb-8">
            <span>Docs</span>
            <ChevronRight size={14} />
            <span className="text-white">{activeContent?.title}</span>
          </div>

          {/* Content Area */}
          <div className="animate-in fade-in slide-in-from-bottom-4 duration-500">
            {activeContent?.content}
          </div>

          {/* Navigation Footer */}
          <div className="mt-16 pt-8 border-t border-white/10 flex justify-between">
             {/* Logic to find prev/next could be added here if needed */}
          </div>
        </div>
      </main>

      {/* Overlay for mobile */}
      {isSidebarOpen && (
        <div 
          className="fixed inset-0 bg-black/50 z-30 md:hidden"
          onClick={() => setIsSidebarOpen(false)}
        />
      )}
    </div>
  );
}
