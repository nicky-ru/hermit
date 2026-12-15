export const quickstartPath = '/llms.txt';
export const skillPath = '/SKILL.md';
export const markdownType = 'text/markdown; charset=utf-8';

export function homepageFormat(accept: string | undefined | null) {
  if (!accept) return 'html';

  const ranges = accept.split(',').map((item) => {
    const [type, ...parameters] = item.toLowerCase().split(';');
    const quality = parameters
      .map((parameter) => parameter.trim())
      .find((parameter) => parameter.startsWith('q='));
    const weight = quality === undefined ? 1 : Number(quality.slice(2));
    return {
      type: type?.trim(),
      weight: weight >= 0 && weight <= 1 ? weight : 0,
    };
  });

  function preference(type: string) {
    const candidates = [type, 'text/*', '*/*'];
    return candidates.map(
      (candidate) => ranges.find((range) => range.type === candidate)?.weight,
    );
  }

  const html = preference('text/html');
  const markdown = preference('text/markdown');
  const htmlWeight = html.find((weight) => weight !== undefined) ?? 0;
  const markdownWeight = markdown.find((weight) => weight !== undefined) ?? 0;
  if (markdownWeight > htmlWeight) return 'markdown';
  if (
    markdownWeight === htmlWeight &&
    markdownWeight > 0 &&
    markdown[0] !== undefined &&
    html[0] === undefined
  ) {
    return 'markdown';
  }
  return htmlWeight > 0 ? 'html' : 'unacceptable';
}
