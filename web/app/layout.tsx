import type { Metadata } from "next";
import "./fonts/noto-sans-kr.css";
import "./globals.css";

export const metadata: Metadata = {
  title: "한평생톡",
  description: "카카오톡 친구 그룹을 관리하고 단체 메시지를 작성합니다.",
};

export default function RootLayout({ children }: LayoutProps<"/">) {
  return (
    <html lang="ko" className="h-full antialiased">
      <body className="min-h-full">{children}</body>
    </html>
  );
}
