import { useEffect, useState } from "react";
import { EMPTY, type Observable } from "rxjs";

export function useClientStream<T, ErrT>(createStream: () => Observable<[T, ErrT]>, deps: any[] = []) {
  const [current, setCurrent] = useState<[T, ErrT]>([null, null] as any);

  useEffect(() => {
    if (current) setCurrent([null, null] as any);

    const subscription = createStream().subscribe((event) => {
      setCurrent(event);
    });

    return () => subscription.unsubscribe();
  }, deps);

  return current;
}

// Optional sections must stop showing previous data and errors as soon as access changes.
export function useOptionalClientStream<T, ErrT>(
  enabled: boolean,
  createStream: () => Observable<[T, ErrT]>,
  deps: readonly unknown[],
) {
  const result = useClientStream(() => enabled ? createStream() : EMPTY, [enabled, ...deps]);
  return enabled ? result : [null, null] as const;
}
