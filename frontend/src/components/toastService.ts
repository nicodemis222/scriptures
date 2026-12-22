export type ToastType = 'success' | 'error' | 'info';
export type ToastHandler = (text: string, type?: ToastType) => void;

let addToastFn: ToastHandler | null = null;

export function showToast(text: string, type: ToastType = 'info') {
  addToastFn?.(text, type);
}

export function registerToastHandler(handler: ToastHandler) {
  addToastFn = handler;
  return () => {
    if (addToastFn === handler) addToastFn = null;
  };
}
