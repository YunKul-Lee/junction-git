import { Msg, Ui } from '../../src/flows/ui';

export interface UiCall {
  method: 'confirm' | 'input' | 'pickMany' | 'pick' | 'info' | 'error' | 'progress';
  msg: Msg;
  actions?: Msg[];
  items?: { label: string; picked?: boolean; value: unknown }[];
  opts?: { value?: string; validate?: (v: string) => Msg | undefined; modal?: boolean; detail?: Msg };
  err?: unknown;
}

/** Scripted Ui: interactive methods consume `answers` in order; an empty queue answers undefined (cancel). */
export class FakeUi implements Ui {
  readonly calls: UiCall[] = [];
  readonly validationErrors: Msg[] = [];
  readonly openedFolders: string[] = [];
  /** Callback of the latest `info` with actions; tests call it to simulate a click. */
  infoPick?: (index: number) => void;
  constructor(public answers: unknown[] = []) {}

  of(method: UiCall['method']): UiCall[] {
    return this.calls.filter((c) => c.method === method);
  }

  private async next<T>(): Promise<T | undefined> {
    const a = this.answers.shift();
    return (typeof a === 'function' ? (a as () => unknown)() : a) as T | undefined;
  }

  async confirm(msg: Msg, actions: Msg[], opts?: { modal?: boolean; detail?: Msg }): Promise<number | undefined> {
    this.calls.push({ method: 'confirm', msg, actions, opts });
    return await this.next<number>();
  }
  async input(
    prompt: Msg,
    opts?: { value?: string; validate?: (v: string) => Msg | undefined },
  ): Promise<string | undefined> {
    this.calls.push({ method: 'input', msg: prompt, opts });
    const answer = await this.next<string>();
    if (answer !== undefined && opts?.validate) {
      const problem = opts.validate(answer);
      if (problem) {
        this.validationErrors.push(problem);
        return undefined; // a rejected answer behaves like a dismissed box
      }
    }
    return answer;
  }
  async pickMany<T>(items: { label: string; picked: boolean; value: T }[], title: Msg): Promise<T[] | undefined> {
    this.calls.push({ method: 'pickMany', msg: title, items });
    const a = await this.next<'all' | T[]>();
    return a === 'all' ? items.map((i) => i.value) : (a as T[] | undefined);
  }
  async pick<T>(items: { label: string; labelMsg?: Msg; description?: string; value: T }[], title: Msg): Promise<T | undefined> {
    this.calls.push({ method: 'pick', msg: title, items });
    return await this.next<T>();
  }
  info(msg: Msg, actions?: Msg[], onPick?: (index: number) => void): void {
    this.calls.push({ method: 'info', msg, actions });
    this.infoPick = onPick;
  }
  error(msg: Msg, err?: unknown): void {
    this.calls.push({ method: 'error', msg, err });
  }
  async openFolder(path: string): Promise<void> {
    this.openedFolders.push(path);
  }
  progress<T>(title: Msg, fn: (signal: AbortSignal) => Promise<T>): Promise<T> {
    this.calls.push({ method: 'progress', msg: title });
    return fn(new AbortController().signal);
  }
}
