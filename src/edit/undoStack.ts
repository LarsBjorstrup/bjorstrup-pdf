/** Generisk fortryd/gentag-stak med fast maksimumslængde og returnering af kasserede poster til oprydning. */
export class UndoStack<T> {
  private undoEntries: T[] = [];
  private redoEntries: T[] = [];
  private readonly maxSize: number;

  constructor(maxSize: number) {
    this.maxSize = maxSize;
  }

  get hasUndo(): boolean {
    return this.undoEntries.length > 0;
  }

  get hasRedo(): boolean {
    return this.redoEntries.length > 0;
  }

  /** Registrerer et nyt trin, tømmer gentag-stakken og returnerer alle kasserede poster. */
  push(entry: T): T[] {
    const dropped = this.redoEntries;
    this.redoEntries = [];
    this.undoEntries.push(entry);
    while (this.undoEntries.length > this.maxSize) {
      const old = this.undoEntries.shift();
      if (old !== undefined) dropped.push(old);
    }
    return dropped;
  }

  pop(undo: boolean): T | undefined {
    return (undo ? this.undoEntries : this.redoEntries).pop();
  }

  pushOpposite(undo: boolean, entry: T): void {
    (undo ? this.redoEntries : this.undoEntries).push(entry);
  }

  clear(): void {
    this.undoEntries = [];
    this.redoEntries = [];
  }
}
