/**
 * Unit tests for image optimization utilities
 * Tests image compression and file size calculations
 */

import { getFileSizeDisplay } from '@/lib/imageOptimization';

describe('Image Optimization Utilities', () => {
  describe('getFileSizeDisplay', () => {
    test('should display file size in Bytes for sizes < 1KB', () => {
      expect(getFileSizeDisplay(0)).toBe('0 Bytes');
      expect(getFileSizeDisplay(512)).toBe('512 Bytes');
      expect(getFileSizeDisplay(1023)).toBe('1023 Bytes');
    });

    test('should display file size in KB for sizes >= 1KB and < 1MB', () => {
      expect(getFileSizeDisplay(1024)).toBe('1 KB');
      expect(getFileSizeDisplay(2048)).toBe('2 KB');
      expect(getFileSizeDisplay(512000)).toBe('500 KB');
    });

    test('should display file size in MB for sizes >= 1MB', () => {
      expect(getFileSizeDisplay(1048576)).toBe('1 MB');
      expect(getFileSizeDisplay(5242880)).toBe('5 MB');
      expect(getFileSizeDisplay(10485760)).toBe('10 MB');
    });

    test('should round to 2 decimal places', () => {
      const result = getFileSizeDisplay(1536); // 1.5 KB
      expect(result).toMatch(/1\.5 KB/);
    });

    test('should handle edge cases correctly', () => {
      expect(getFileSizeDisplay(1)).toBe('1 Bytes');
      expect(getFileSizeDisplay(1024 * 1024)).toBe('1 MB');
    });
  });
});

describe('makeListingPhoto', () => {
  const realImage = globalThis.Image;
  const realCreateElement = document.createElement.bind(document);
  let canvas;

  beforeEach(() => {
    // jsdom can't decode images or draw, so stand in for the photo and the canvas.
    globalThis.Image = class {
      set src(_value) { this.width = this.naturalW; this.height = this.naturalH; setTimeout(() => this.onload()); }
    };
    canvas = {
      getContext: () => ({ fillRect: jest.fn(), drawImage: jest.fn() }),
      toBlob: jest.fn((done, type) => done(new Blob(['x'], { type }))),
    };
    jest.spyOn(document, 'createElement').mockImplementation((tag) => (tag === 'canvas' ? canvas : realCreateElement(tag)));
  });

  afterEach(() => {
    globalThis.Image = realImage;
    jest.restoreAllMocks();
  });

  async function photoFrom(width, height) {
    globalThis.Image.prototype.naturalW = width;
    globalThis.Image.prototype.naturalH = height;
    const { makeListingPhoto } = await import('@/lib/imageOptimization');
    return makeListingPhoto(new File(['raw'], 'garage.jpg', { type: 'image/jpeg' }));
  }

  test('shrinks a phone photo to 1600px on its longest side, as a quality 0.8 JPEG', async () => {
    const photo = await photoFrom(4032, 3024);
    expect([canvas.width, canvas.height]).toEqual([1600, 1200]);
    expect(canvas.toBlob).toHaveBeenCalledWith(expect.any(Function), 'image/jpeg', 0.8);
    expect(photo.type).toBe('image/jpeg');
  });

  test('shrinks a portrait photo by its height', async () => {
    await photoFrom(3024, 4032);
    expect([canvas.width, canvas.height]).toEqual([1200, 1600]);
  });

  test('leaves a photo that is already small at its own size', async () => {
    await photoFrom(1024, 768);
    expect([canvas.width, canvas.height]).toEqual([1024, 768]);
  });
});
