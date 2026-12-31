import React from 'react';

export default function App() {
  return (
    <div className="min-h-dvh w-full bg-[#E0E0D8] text-[#161616] flex items-center justify-center p-6">
      <main className="w-full max-w-md rounded-[28px] bg-[#FFFFFF] border border-[#3A3A36]/15 p-7">
        <p className="text-[12px] text-[#5E5F5A]">LocalDrop</p>
        <h1 className="mt-1.5 text-[28px] font-light tracking-[-0.02em]">
          LocalDrop for Android
        </h1>
        <p className="mt-3 text-[14px] text-[#5E5F5A] leading-relaxed">
          The functional app is the native Android build in the{' '}
          <code className="rounded bg-[#EAEAE3] px-1.5 py-0.5 text-[13px]">mobile/</code>{' '}
          project. It uses real UDP discovery, a local HTTP transfer server, and Kotlin
          streaming uploads — no mock devices, files, or simulated transfers.
        </p>
        <p className="mt-3 text-[13px] text-[#5E5F5A] leading-relaxed">
          Push to <code className="rounded bg-[#EAEAE3] px-1.5 py-0.5">main</code> or run the{' '}
          <strong className="font-medium text-[#161616]">Build LocalDrop Android APK</strong>{' '}
          workflow to download the installable release APK.
        </p>
      </main>
    </div>
  );
}
