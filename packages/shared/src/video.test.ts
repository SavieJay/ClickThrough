import { describe, expect, it } from 'vitest';
import { parseVideoUrl } from './video';

describe('parseVideoUrl', () => {
  it.each([
    ['https://www.youtube.com/watch?v=dQw4w9WgXcQ', { type: 'youtube', ref: 'dQw4w9WgXcQ' }],
    ['https://youtu.be/dQw4w9WgXcQ?t=3', { type: 'youtube', ref: 'dQw4w9WgXcQ' }],
    ['https://youtube.com/shorts/dQw4w9WgXcQ', { type: 'youtube', ref: 'dQw4w9WgXcQ' }],
    ['https://vimeo.com/76979871', { type: 'vimeo', ref: '76979871' }],
    ['https://vimeo.com/76979871/abc123ef', { type: 'vimeo', ref: '76979871', hash: 'abc123ef' }],
    [
      'https://player.vimeo.com/video/76979871?h=ff00',
      { type: 'vimeo', ref: '76979871', hash: 'ff00' },
    ],
    ['https://acme.wistia.com/medias/abc123xyz', { type: 'wistia', ref: 'abc123xyz' }],
    ['https://fast.wistia.net/embed/iframe/abc123xyz', { type: 'wistia', ref: 'abc123xyz' }],
    [
      'https://cdn.example.com/a/master.m3u8',
      { type: 'url', ref: 'https://cdn.example.com/a/master.m3u8', format: 'hls' },
    ],
    [
      'https://cdn.example.com/a.mp4',
      { type: 'url', ref: 'https://cdn.example.com/a.mp4', format: 'file' },
    ],
    [
      'https://bucket.s3.us-east-1.amazonaws.com/v.mp4?X-Amz-Signature=x',
      { type: 's3', ref: 'https://bucket.s3.us-east-1.amazonaws.com/v.mp4?X-Amz-Signature=x' },
    ],
  ])('parses %s', (input, expected) => {
    expect(parseVideoUrl(input)).toEqual(expected);
  });

  it.each([
    'not a url',
    'ftp://x.com/a.mp4',
    'javascript:alert(1)',
    'https://youtube.com/watch?v=short',
  ])('rejects %s', (input) => {
    expect(parseVideoUrl(input)).toBeNull();
  });
});
