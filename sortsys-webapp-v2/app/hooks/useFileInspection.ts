import { useEffect, useState } from "react";

type Inspection<T> =
  | { file: File; data: T; error?: never }
  | { file: File; data?: never; error: { cause: unknown } };

/** An inspection belongs to the selected file, not to the input element. */
export function useFileInspection<T>(
  file: File | null,
  inspect: (file: File, signal: AbortSignal) => Promise<T>,
  fallbackError: string,
) {
  const [inspection, setInspection] = useState<Inspection<T> | null>(null);

  useEffect(() => {
    if (!file) {
      setInspection(null);
      return;
    }

    const controller = new AbortController();
    const finish = (result: Inspection<T>) => {
      if (!controller.signal.aborted) setInspection(result);
    };
    void inspect(file, controller.signal).then(
      (data) => finish({ file, data }),
      (cause: unknown) => finish({ file, error: { cause } }),
    );

    return () => controller.abort();
  }, [file, inspect]);

  const current = inspection?.file === file ? inspection : null;
  if (current?.error) {
    const { cause } = current.error;
    const error = cause instanceof Error ? cause.message : fallbackError;
    return { data: undefined, error, loading: false };
  }

  return { data: current?.data, error: null, loading: file !== null && !current };
}
