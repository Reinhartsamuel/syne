import "./global.css";
import NextTopLoader from "nextjs-toploader";

import Footer from "../src/components/layout/Footer";
import Topbar from "./components/Topbar";
import BottomNav from "./components/BottomNav";
import { AuthProvider } from "./context/AuthContext";
import SessionExpiredToast from "./components/SessionExpiredToast";

export const metadata = {
  title: "Cuantum",
  description: "Frontend for Cuantum strategy copier",
};

export default function RootLayout({ children }) {
  return (
    <html lang="en">
      <body>
        <AuthProvider>
          <NextTopLoader 
            color="#B6F26F"
            initialPosition={0.08}
            crawlSpeed={200}
            height={3}
            crawl={true}
            showSpinner={false}
            easing="ease"
            speed={200}
            shadow="0 0 10px #B6F26F,0 0 5px #B6F26F"
          />
          <SessionExpiredToast />
          <Topbar/>
          <main className="pb-20 md:pb-0">{children}</main>
          <BottomNav />
          <Footer />
        </AuthProvider>
      </body>
    </html>
  );
}
