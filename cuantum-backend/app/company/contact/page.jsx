"use client";

import { Instagram, Twitter, Youtube, Inbox } from "lucide-react";

export default function Contact() {
  return (
    <div className="min-h-screen bg-[#063a29] relative overflow-hidden text-white pt-24 pb-12">
      {/* Background Gradients */}
      <div className="absolute top-0 left-0 w-full h-full bg-gradient-to-br from-[#0b1210] via-[#0b1210] to-[#15211A] opacity-90 z-0"></div>
      <div className="absolute top-0 right-0 w-[500px] h-[500px] bg-[#B6F26F] opacity-5 rounded-full blur-[100px] translate-x-1/3 -translate-y-1/3 pointer-events-none"></div>
      
      {/* Decorative Circles */}
      <div className="absolute top-20 right-20 w-[600px] h-[600px] border border-white/5 rounded-full pointer-events-none z-0"></div>
      <div className="absolute top-20 right-20 w-[800px] h-[800px] border border-white/5 rounded-full pointer-events-none z-0"></div>
      <div className="absolute top-[180px] right-[280px] w-3 h-3 bg-white rounded-full z-0"></div>

      <div className="container mx-auto px-4 max-w-6xl relative z-10">
        
        <div className="grid lg:grid-cols-2 gap-16 items-start">
          
          {/* Left Column */}
          <div className="pt-8">
            <h1 className="text-5xl font-bold mb-4">Contact Us</h1>
            <p className="text-lg text-gray-300 mb-8 max-w-md">
              Our Support Champions are available daily and will be ready to assist you in English.
            </p>

            {/* Social Icons */}
            <div className="flex gap-6 mb-16">
              <a href="https://www.instagram.com/cuantumid/" target="_blank" rel="noopener noreferrer" className="bg-white/5 hover:bg-white/10 p-3 rounded-full transition-colors">
                <Instagram size={24} />
              </a>
              <a href="https://x.com/cuantumid" target="_blank" rel="noopener noreferrer" className="bg-white/5 hover:bg-white/10 p-3 rounded-full transition-colors">
                <Twitter size={24} />
              </a>
            </div>

            <div className="space-y-10">
              {/* Get in touch */}
              <div>
                <h3 className="text-2xl font-bold mb-2">Get in touch with us</h3>
                <p className="text-gray-400 max-w-sm">
                  Thanks for dropping by! Drop us a line or use the contact form below to get in touch.
                </p>
              </div>



              {/* Chat to us */}
              <div>
                <h3 className="text-xl font-bold mb-2">Chat to us</h3>
                <p className="text-gray-400 mb-1">Our friendly team is here to help</p>
                <a href="mailto:cuantum.id@gmail.com" className="font-medium text-white hover:text-[#B6F26F] transition-colors">
                  support@cuantum.io
                </a>
              </div>
            </div>
          </div>

          {/* Right Column - Form Card */}
          <div className="bg-[#15211A] rounded-3xl p-8 md:p-10 border border-white/5 shadow-2xl relative">
            <div className="flex items-start gap-4 mb-8">
              <div className="bg-[#B6F26F]/10 p-3 rounded-xl text-[#B6F26F]">
                <Inbox size={32} />
              </div>
              <p className="text-gray-300 text-sm leading-relaxed pt-1">
                Whether you have a question, feedback, or just want to share your thoughts, our team is here to listen and help.
              </p>
            </div>

            <form className="space-y-6" onSubmit={(e) => e.preventDefault()}>
              <div>
                <label className="block text-gray-400 text-sm mb-2">First Name<span className="text-red-500">*</span></label>
                <input 
                  type="text" 
                  className="w-full bg-transparent border border-white/20 rounded-full px-5 py-3 text-white focus:border-[#B6F26F] outline-none transition-colors"
                  required 
                />
              </div>

              <div>
                <label className="block text-gray-400 text-sm mb-2">Last Name<span className="text-red-500">*</span></label>
                <input 
                  type="text" 
                  className="w-full bg-transparent border border-white/20 rounded-full px-5 py-3 text-white focus:border-[#B6F26F] outline-none transition-colors"
                  required 
                />
              </div>

              <div>
                <label className="block text-gray-400 text-sm mb-2">What can we help you with?<span className="text-red-500">*</span></label>
                <textarea 
                  className="w-full bg-transparent border border-white/20 rounded-2xl px-5 py-4 text-white focus:border-[#B6F26F] outline-none transition-colors h-32 resize-none"
                  required 
                ></textarea>
              </div>

              <button className="w-full bg-gradient-to-r from-[#B6F26F] to-[#8edb3f] text-[#0b1210] font-bold py-4 rounded-full hover:opacity-90 transition-opacity mt-4">
                Submit
              </button>
            </form>
          </div>

        </div>
      </div>
    </div>
  );
}
