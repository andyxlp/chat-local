export class GitInspectionError extends Error {
  constructor(code) {
    super(code)
    this.code = code
  }
}
