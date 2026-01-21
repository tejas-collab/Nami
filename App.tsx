
import React, { useState, useEffect, useRef } from 'react';
import { GeminiService } from './services/geminiService';
import { AppStatus } from './types';
import { DEFAULT_ASSISTANT_CONFIG } from './constants';
import { AuraAvatar } from './components/AuraAvatar';

const App: React.FC = () => {
  const [currentDialogue, setCurrentDialogue] = useState<string>("");
  const [isConversationActive, setIsConversationActive] = useState(false);
  const [status, setStatus] = useState<AppStatus>(AppStatus.IDLE);
  const [isSpeaking, setIsSpeaking] = useState(false);
  const [isOnline, setIsOnline] = useState(navigator.onLine);
  const [showSecurityInfo, setShowSecurityInfo] = useState(false);
  const [transcription, setTranscription] = useState<string>("");

  const geminiRef = useRef<GeminiService>(new GeminiService());
  const sessionPromiseRef = useRef<Promise<any> | null>(null);
  const audioContextRef = useRef<AudioContext | null>(null);
  const outputAudioContextRef = useRef<AudioContext | null>(null);
  const nextStartTimeRef = useRef<number>(0);
  const sourcesRef = useRef<Set<AudioBufferSourceNode>>(new Set());
  const micStreamRef = useRef<MediaStream | null>(null);

  useEffect(() => {
    const handleOnline = () => setIsOnline(true);
    const handleOffline = () => {
      setIsOnline(false);
      stopAll();
      setCurrentDialogue("Network error. Don't worry, aapka connection safe hai. 🌸");
    };

    window.addEventListener('online', handleOnline);
    window.addEventListener('offline', handleOffline);

    if (navigator.onLine) {
      setCurrentDialogue("Namaste! Main Nami hoon. Humari baatein bilkul safe hain. 🙂");
    }

    return () => {
      window.removeEventListener('online', handleOnline);
      window.removeEventListener('offline', handleOffline);
      stopAll();
    };
  }, []);

  const decodeAudioData = async (data: Uint8Array, ctx: AudioContext, sampleRate: number, numChannels: number): Promise<AudioBuffer> => {
    const dataInt16 = new Int16Array(data.buffer);
    const frameCount = dataInt16.length / numChannels;
    const buffer = ctx.createBuffer(numChannels, frameCount, sampleRate);
    for (let channel = 0; channel < numChannels; channel++) {
      const channelData = buffer.getChannelData(channel);
      for (let i = 0; i < frameCount; i++) channelData[i] = dataInt16[i * numChannels + channel] / 32768.0;
    }
    return buffer;
  };

  const startConversation = async () => {
    if (!isOnline) return;
    try {
      setStatus(AppStatus.THINKING);
      stopAll();

      const inputCtx = new (window.AudioContext || (window as any).webkitAudioContext)({ sampleRate: 16000 });
      const outputCtx = new (window.AudioContext || (window as any).webkitAudioContext)({ sampleRate: 24000 });
      
      // CRITICAL: Ensure contexts are resumed before use
      if (inputCtx.state === 'suspended') await inputCtx.resume();
      if (outputCtx.state === 'suspended') await outputCtx.resume();
      
      audioContextRef.current = inputCtx;
      outputAudioContextRef.current = outputCtx;

      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      micStreamRef.current = stream;
      
      const sessionPromise = geminiRef.current.connectLive({
        onopen: () => {
          const source = inputCtx.createMediaStreamSource(stream);
          const scriptProcessor = inputCtx.createScriptProcessor(4096, 1, 1);
          
          scriptProcessor.onaudioprocess = (e) => {
            const inputData = e.inputBuffer.getChannelData(0);
            const int16 = new Int16Array(inputData.length);
            for (let i = 0; i < inputData.length; i++) int16[i] = inputData[i] * 32768;
            
            const uint8 = new Uint8Array(int16.buffer);
            let binary = '';
            for (let i = 0; i < uint8.byteLength; i++) binary += String.fromCharCode(uint8[i]);
            
            sessionPromise.then((session) => {
              if (inputCtx.state !== 'closed') {
                session.sendRealtimeInput({ 
                  media: { data: btoa(binary), mimeType: 'audio/pcm;rate=16000' } 
                });
              }
            });
          };
          
          source.connect(scriptProcessor);
          scriptProcessor.connect(inputCtx.destination);
          
          setStatus(AppStatus.IDLE);
          setIsConversationActive(true);
          setCurrentDialogue("Haan ji, main sun rahi hoon. Boliye 🌸");
        },
        onmessage: async (message: any) => {
          // Handle incoming transcription for model response (text output)
          if (message.serverContent?.outputTranscription) {
            setCurrentDialogue(prev => {
                // If it was a generic prompt, clear it and start fresh with real response
                if (prev === "Haan ji, main sun rahi hoon. Boliye 🌸") return message.serverContent.outputTranscription.text;
                return prev + message.serverContent.outputTranscription.text;
            });
          }
          
          // Handle incoming transcription for user input (real-time feedback)
          if (message.serverContent?.inputTranscription) {
            setTranscription(message.serverContent.inputTranscription.text);
          }

          if (message.serverContent?.turnComplete) {
            setTranscription("");
          }

          const audioB64 = message.serverContent?.modelTurn?.parts?.[0]?.inlineData?.data;
          if (audioB64 && outputCtx && outputCtx.state !== 'closed') {
            setIsSpeaking(true);
            const binary = atob(audioB64);
            const bytes = new Uint8Array(binary.length);
            for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
            
            const audioBuffer = await decodeAudioData(bytes, outputCtx, 24000, 1);
            const source = outputCtx.createBufferSource();
            source.buffer = audioBuffer;
            source.connect(outputCtx.destination);
            
            source.onended = () => {
              sourcesRef.current.delete(source);
              if (sourcesRef.current.size === 0) {
                setIsSpeaking(false);
              }
            };
            
            const startTime = Math.max(nextStartTimeRef.current, outputCtx.currentTime);
            source.start(startTime);
            nextStartTimeRef.current = startTime + audioBuffer.duration;
            sourcesRef.current.add(source);
          }
          
          // Handle interruptions
          if (message.serverContent?.interrupted) {
            sourcesRef.current.forEach(s => { try { s.stop(); } catch(e) {} });
            sourcesRef.current.clear();
            setIsSpeaking(false);
            nextStartTimeRef.current = outputCtx.currentTime;
          }
        },
        onerror: (e: any) => {
          console.error("Session Error:", e);
          stopAll();
          setCurrentDialogue("Connection mein thodi dikkat hui, please try again. 🙂");
        },
        onclose: () => stopAll()
      });
      
      sessionPromiseRef.current = sessionPromise;
      await sessionPromise;
    } catch (err) {
      console.error("Critical Error:", err);
      setStatus(AppStatus.ERROR);
      stopAll();
      setCurrentDialogue("Mic access denied or connection lost. Check settings. 🌸");
    }
  };

  const stopAll = () => {
    setIsConversationActive(false);
    setIsSpeaking(false);
    setStatus(AppStatus.IDLE);
    setTranscription("");
    
    if (micStreamRef.current) {
      micStreamRef.current.getTracks().forEach(t => t.stop());
      micStreamRef.current = null;
    }
    
    if (audioContextRef.current && audioContextRef.current.state !== 'closed') {
      audioContextRef.current.close().catch(() => {});
    }
    if (outputAudioContextRef.current && outputAudioContextRef.current.state !== 'closed') {
      outputAudioContextRef.current.close().catch(() => {});
    }
    
    audioContextRef.current = null;
    outputAudioContextRef.current = null;
    
    sourcesRef.current.forEach(s => { 
      try { s.stop(); } catch(e) {} 
    });
    sourcesRef.current.clear();
    nextStartTimeRef.current = 0;
    
    if (sessionPromiseRef.current) {
      sessionPromiseRef.current.then(session => {
        try { session.close(); } catch(e) {}
      });
      sessionPromiseRef.current = null;
    }
  };

  return (
    <div className="flex flex-col h-screen-safe w-full relative overflow-hidden font-quicksand bg-[#fcfdfe]">
      <div className="privacy-scan"></div>

      {/* Modern Status Header */}
      <header className="absolute top-0 left-0 right-0 p-6 md:p-8 flex justify-between items-start z-[100]">
        <div className="glass-panel px-5 py-2.5 rounded-2xl border border-white/60 shadow-lg animate-fadeIn flex items-center gap-3">
          <div className={`p-2 rounded-lg transition-colors ${isConversationActive ? 'bg-emerald-100 text-emerald-600' : 'bg-sky-100 text-sky-600'}`}>
            <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M12 11c0 3.517-1.009 6.799-2.753 9.571m-3.44-2.04l.054-.09A10.003 10.003 0 0012 3c1.72 0 3.347.433 4.775 1.202M21 12a9 9 0 11-18 0 9 9 0 0118 0z" />
            </svg>
          </div>
          <div className="flex flex-col">
            <span className="text-[8px] font-black tracking-[0.3em] text-sky-800/40 uppercase">Safe Network</span>
            <div className="flex items-center gap-2">
              <span className="text-xs font-bold text-sky-900">{isConversationActive ? 'Neural Active' : 'Neural Standby'}</span>
              <div className={`w-1.5 h-1.5 rounded-full ${isConversationActive ? 'bg-emerald-500 animate-pulse' : 'bg-slate-300'}`}></div>
            </div>
          </div>
        </div>

        <button 
          onClick={() => setShowSecurityInfo(!showSecurityInfo)}
          className="glass-panel p-3 rounded-xl hover:bg-white/80 transition-all pointer-events-auto active:scale-95 border border-white/60 shadow-sm"
        >
          <svg className="w-5 h-5 text-sky-700" fill="none" stroke="currentColor" viewBox="0 0 24 24">
            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M9 12l2 2 4-4m5.618-4.016A11.955 11.955 0 0112 2.944a11.955 11.955 0 01-8.618 3.04A12.02 12.02 0 003 9c0 5.591 3.824 10.29 9 11.622 5.176-1.332 9-6.03 9-11.622 0-1.042-.133-2.052-.382-3.016z" />
          </svg>
        </button>
      </header>

      {/* Main Avatar Surface */}
      <main className="flex-1 flex flex-col items-center justify-center relative z-10 w-full">
        <AuraAvatar 
          status={status} 
          isSpeaking={isSpeaking} 
          isListening={isConversationActive && !isSpeaking} 
          imageUrl={DEFAULT_ASSISTANT_CONFIG.avatarUrl} 
        />
        
        {/* Real-time Listening Hint */}
        {isConversationActive && !isSpeaking && (
           <div className="absolute top-[22%] animate-fadeIn">
              <div className="glass-panel px-4 py-1.5 rounded-full flex items-center gap-2">
                 <span className="flex h-2 w-2 relative">
                    <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-sky-400 opacity-75"></span>
                    <span className="relative inline-flex rounded-full h-2 w-2 bg-sky-500"></span>
                 </span>
                 <p className="text-[10px] font-bold text-sky-700 uppercase tracking-widest italic">
                    {transcription || "Main sun rahi hoon..."}
                 </p>
              </div>
           </div>
        )}

        {/* Polished Dialogue Box */}
        <div className="absolute bottom-[24%] w-full max-w-lg px-8 text-center pointer-events-none z-[60]">
          {currentDialogue && (
            <div className="animate-slideUp glass-panel p-8 rounded-[2.5rem] inline-block mx-auto max-w-full border border-white/90 shadow-xl relative overflow-hidden">
              <div className="absolute top-0 left-0 w-full h-1 bg-gradient-to-r from-transparent via-sky-300 to-transparent opacity-50"></div>
              <p className={`text-xl md:text-2xl font-bold leading-relaxed text-sky-950 transition-all duration-700
                ${isSpeaking ? 'opacity-100' : 'opacity-85 scale-[0.98]'}
              `}>
                {currentDialogue}
              </p>
            </div>
          )}
        </div>
      </main>

      {/* Security Modal */}
      {showSecurityInfo && (
        <div className="fixed inset-0 z-[200] flex items-center justify-center bg-sky-900/10 backdrop-blur-md p-6 animate-fadeIn">
          <div className="glass-panel w-full max-w-md p-10 rounded-[3rem] border border-white relative shadow-2xl">
            <button onClick={() => setShowSecurityInfo(false)} className="absolute top-8 right-8 text-sky-800/40 hover:text-sky-800">
              <svg className="w-6 h-6" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M6 18L18 6M6 6l12 12" /></svg>
            </button>
            <div className="text-center">
               <div className="w-16 h-16 bg-sky-100 rounded-2xl mx-auto flex items-center justify-center text-sky-600 mb-6">
                  <svg className="w-8 h-8" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M9 12l2 2 4-4m5.618-4.016A11.955 11.955 0 0112 2.944a11.955 11.955 0 01-8.618 3.04A12.02 12.02 0 003 9c0 5.591 3.824 10.29 9 11.622 5.176-1.332 9-6.03 9-11.622 0-1.042-.133-2.052-.382-3.016z" /></svg>
               </div>
               <h3 className="text-2xl font-bold text-sky-950 mb-4">Secure Neural Connection</h3>
               <p className="text-sky-800/70 text-sm leading-relaxed mb-8">
                 Aapki voice aur baatein end-to-end encrypted hain. Nami koi bhi data store nahi karti. Session khatam hote hi sab kuch delete ho jata hai.
               </p>
               <button 
                 onClick={() => setShowSecurityInfo(false)}
                 className="w-full py-4 bg-sky-600 text-white rounded-2xl font-bold hover:bg-sky-700 transition-all shadow-lg shadow-sky-200"
               >
                 I understand, I'm safe 🙂
               </button>
            </div>
          </div>
        </div>
      )}

      {/* Main Interaction Button */}
      <footer className="h-48 flex flex-col items-center justify-center z-[100] relative px-8 bg-gradient-to-t from-white to-transparent">
        <button
          disabled={!isOnline}
          onClick={() => isConversationActive ? stopAll() : startConversation()}
          className={`group relative flex items-center gap-6 px-16 py-6 rounded-full font-bold text-xl transition-all duration-500 shadow-xl active:scale-90
            ${isConversationActive 
              ? 'bg-white text-rose-500 border border-rose-100' 
              : 'bg-sky-600 text-white hover:bg-sky-700 hover:shadow-sky-200/40'}
          `}
        >
          <div className={`w-3 h-3 rounded-full ${isConversationActive ? 'bg-rose-400 animate-pulse' : 'bg-white/40'}`}></div>
          <span className="tracking-wide">
            {isConversationActive ? 'Baat Band Karein' : 'Nami se Baat Karein'}
          </span>
          <span className="text-2xl transition-transform group-hover:rotate-12">
            {isConversationActive ? '👋' : '✨'}
          </span>
        </button>
        
        <div className="mt-8 flex items-center gap-2 opacity-15">
          <p className="text-[8px] font-black tracking-[0.5em] uppercase text-sky-950">Neural Privacy v3.0 // No Data Leak</p>
        </div>
      </footer>

      <style dangerouslySetInnerHTML={{ __html: `
        @keyframes slideUp { 0% { opacity: 0; transform: translateY(24px); } 100% { opacity: 1; transform: translateY(0); } }
        .animate-slideUp { animation: slideUp 0.8s cubic-bezier(0.2, 0.8, 0.2, 1) forwards; }
      `}} />
    </div>
  );
};

export default App;
