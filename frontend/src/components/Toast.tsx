import { useState, useEffect, useCallback, useRef } from 'react';
import { registerToastHandler, type ToastType } from './toastService';

interface ToastMessage {
  id: number;
  text: string;
  type: ToastType;
}

export function ToastContainer() {
  const [toasts, setToasts] = useState<ToastMessage[]>([]);
  const nextIdRef = useRef(0);
  const timersRef = useRef<Map<number, ReturnType<typeof setTimeout>>>(new Map());

  const addToast = useCallback((text: string, type: ToastType = 'info') => {
    const id = ++nextIdRef.current;
    setToasts(prev => [...prev, { id, text, type }]);
    const timer = setTimeout(() => {
      timersRef.current.delete(id);
      setToasts(prev => prev.filter(t => t.id !== id));
    }, 3000);
    timersRef.current.set(id, timer);
  }, []);

  useEffect(() => {
    const unregister = registerToastHandler(addToast);
    const timers = timersRef.current;
    return () => {
      unregister();
      // Don't leave dismissal timers (and their setState) running past unmount.
      for (const t of timers.values()) clearTimeout(t);
      timers.clear();
    };
  }, [addToast]);

  if (toasts.length === 0) return null;

  return (
    <div className="toast-container">
      {toasts.map(t => (
        <div key={t.id} className={`toast toast-${t.type}`}>
          {t.text}
        </div>
      ))}
    </div>
  );
}
