/**
 * Image Optimization Utility
 * Compresses images before uploading to reduce file size and bandwidth
 */

export async function compressImage(file, maxWidth = 2560, maxHeight = 1920, quality = 0.85) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();

    reader.onload = (event) => {
      const img = new Image();
      img.onload = () => {
        const canvas = document.createElement('canvas');
        let width = img.width;
        let height = img.height;

        // Calculate new dimensions maintaining aspect ratio
        if (width > height) {
          if (width > maxWidth) {
            height = Math.round((height * maxWidth) / width);
            width = maxWidth;
          }
        } else {
          if (height > maxHeight) {
            width = Math.round((width * maxHeight) / height);
            height = maxHeight;
          }
        }

        canvas.width = width;
        canvas.height = height;

        const ctx = canvas.getContext('2d');
        ctx.fillStyle = '#fff';
        ctx.fillRect(0, 0, width, height);
        ctx.drawImage(img, 0, 0, width, height);

        canvas.toBlob(
          (blob) => {
            const compressedFile = new File([blob], file.name, {
              type: 'image/jpeg',
              lastModified: Date.now(),
            });
            resolve(compressedFile);
          },
          'image/jpeg',
          quality
        );
      };
      img.onerror = () => reject(new Error('Failed to load image'));
      img.src = /** @type {string} */ (event.target.result);
    };
    reader.onerror = () => reject(new Error('Failed to read file'));
    reader.readAsDataURL(file);
  });
}

// A listing photo as stored and shown on the sale page. 1600px on the longest side is sharper than
// any screen shows it (about 1100px on a phone or a desktop's photo column), and is a quarter of
// the download of the 2560px copies kept before Nov 2026, which made sale pages slow on phones.
export const LISTING_PHOTO_MAX_PX = 1600;
export function makeListingPhoto(file) {
  return compressImage(file, LISTING_PHOTO_MAX_PX, LISTING_PHOTO_MAX_PX, 0.8);
}

// Small JPEG for list and map views (cards show photos at about 300px wide).
export function makeThumbnail(file) {
  return compressImage(file, 480, 480, 0.75);
}

/**
 * Get optimized file size display
 */
export function getFileSizeDisplay(bytes) {
  if (bytes === 0) return '0 Bytes';
  const k = 1024;
  const sizes = ['Bytes', 'KB', 'MB'];
  const i = Math.floor(Math.log(bytes) / Math.log(k));
  return Math.round((bytes / Math.pow(k, i)) * 100) / 100 + ' ' + sizes[i];
}
