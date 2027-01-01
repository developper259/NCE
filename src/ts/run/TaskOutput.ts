/** Redact complete configured values, including values split between chunks. */
export class TaskOutputRedactor {
  private pending = "";
  private readonly secrets: string[];

  constructor(values: readonly string[]) {
    this.secrets = [...new Set(values.filter(Boolean))].sort((a, b) => b.length - a.length);
  }

  write(chunk: string, last = false): string {
    if (!this.secrets.length) return chunk;
    const input = this.pending + chunk;
    let offset = 0;
    let output = "";
    while (offset < input.length) {
      const remaining = input.length - offset;
      if (!last && this.secrets.some((value) => value.length > remaining && value.startsWith(input.slice(offset))))
        break;
      const secret = this.secrets.find((value) => input.startsWith(value, offset));
      if (secret) {
        output += "[redacted]";
        offset += secret.length;
      } else {
        output += input[offset++];
      }
    }
    this.pending = input.slice(offset);
    return output;
  }
}
