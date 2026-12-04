// Shared label constants and paragraph renderer for the five-questions display (status, why, evidence, decision).


export const FQ = {
    status: 'Status',
    why: 'Why',
    evidence: 'Evidence',
    decision: 'Decision needed',
} as const;

export type FqQuestion = typeof FQ[keyof typeof FQ];

export function fqLine(question: FqQuestion, text: string): HTMLParagraphElement {
    const p = document.createElement('p');
    p.className = 'fq-line';
    p.dataset.question = question;
    const label = document.createElement('strong');
    label.textContent = `${question}: `;
    p.append(label, document.createTextNode(text));
    return p;
}
