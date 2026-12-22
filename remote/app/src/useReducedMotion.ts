import { useEffect, useState } from 'react';
import { AccessibilityInfo } from 'react-native';

/** Keep motion off until the OS preference is known. A live change wins over a late initial read. */
export function useReducedMotion(enabled = true) {
  const [reduced, setReduced] = useState(true);
  useEffect(() => {
    if (!enabled) return;
    let pending = true;
    const subscription = AccessibilityInfo.addEventListener('reduceMotionChanged', value => {
      pending = false;
      setReduced(value);
    });
    void AccessibilityInfo.isReduceMotionEnabled().then(value => {
      if (pending) setReduced(value);
    }).catch(() => {});
    return () => {
      pending = false;
      subscription.remove();
    };
  }, [enabled]);
  return reduced;
}
