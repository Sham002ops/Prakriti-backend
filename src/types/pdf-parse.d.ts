declare module 'pdf-parse/lib/pdf-parse' {
  interface PdfParseResult {
    numpages: number;
    text: string;
    info?: {
      Title?: string;
      Author?: string;
    };
  }
  function pdfParse(dataBuffer: Buffer, options?: Record<string, unknown>): Promise<PdfParseResult>;
  export = pdfParse;
}
