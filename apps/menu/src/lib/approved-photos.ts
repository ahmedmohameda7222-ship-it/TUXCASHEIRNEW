// Editorial fallback images approved for these exact published product identities.
// A current published Catalog image always takes precedence.
import image0 from '../assets/menu-food/classic-hawawshi.jpg';
import image1 from '../assets/menu-food/tux-hawawshi.jpg';
import image2 from '../assets/menu-food/water.jpg';
import image3 from '../assets/menu-food/classic-fries.jpg';
import image4 from '../assets/menu-food/cheese-fries.jpg';
import image5 from '../assets/menu-food/chili-fries.jpg';
import image6 from '../assets/menu-food/tux-fries.jpg';
import image7 from '../assets/menu-food/doppy-fries.jpg';
import image8 from '../assets/menu-food/extra-tux-fries.jpg';
import image9 from '../assets/menu-food/extra-doppy-fries.jpg';
import image10 from '../assets/menu-food/extra-wedges.jpg';
import image11 from '../assets/menu-food/extra-smashed-patty.jpg';
import image12 from '../assets/menu-food/extra-bacon.jpg';
import image13 from '../assets/menu-food/extra-cheese.jpg';
import image14 from '../assets/menu-food/extra-ranch.jpg';
import image15 from '../assets/menu-food/extra-mushroom.jpg';
import image16 from '../assets/menu-food/extra-caramelized-onion.jpg';
import image17 from '../assets/menu-food/extra-jalapeno.jpg';
import image18 from '../assets/menu-food/extra-tux-sauce.jpg';
import image19 from '../assets/menu-food/extra-bun.jpg';
import image20 from '../assets/menu-food/extra-pickle.jpg';
import image21 from '../assets/menu-food/extra-mozarella.jpg';
import image22 from '../assets/menu-food/extra-tux-hawawshi-sauce.jpg';
import image23 from '../assets/menu-food/extra-sauce-selection.jpg';
import image24 from '../assets/menu-food/single-tux-burger.jpg';
import image25 from '../assets/menu-food/double-tux-burger.jpg';
import image26 from '../assets/menu-food/triple-tux-burger.jpg';
import image27 from '../assets/menu-food/tux-quatro.jpg';
import image28 from '../assets/menu-food/johnnys.jpg';
import image29 from '../assets/menu-food/single-tuxify.jpg';
import image30 from '../assets/menu-food/double-tuxify.jpg';
import image31 from '../assets/menu-food/triple-tuxify.jpg';
import image32 from '../assets/menu-food/quatro-tuxify.jpg';
import heroWebp from '../assets/menu-food/double-tuxify-hero.webp';
import webp0 from '../assets/menu-food/classic-hawawshi.webp';
import webp1 from '../assets/menu-food/tux-hawawshi.webp';
import webp2 from '../assets/menu-food/water.webp';
import webp3 from '../assets/menu-food/classic-fries.webp';
import webp4 from '../assets/menu-food/cheese-fries.webp';
import webp5 from '../assets/menu-food/chili-fries.webp';
import webp6 from '../assets/menu-food/tux-fries.webp';
import webp7 from '../assets/menu-food/doppy-fries.webp';
import webp8 from '../assets/menu-food/extra-tux-fries.webp';
import webp9 from '../assets/menu-food/extra-doppy-fries.webp';
import webp10 from '../assets/menu-food/extra-wedges.webp';
import webp11 from '../assets/menu-food/extra-smashed-patty.webp';
import webp12 from '../assets/menu-food/extra-bacon.webp';
import webp13 from '../assets/menu-food/extra-cheese.webp';
import webp14 from '../assets/menu-food/extra-ranch.webp';
import webp15 from '../assets/menu-food/extra-mushroom.webp';
import webp16 from '../assets/menu-food/extra-caramelized-onion.webp';
import webp17 from '../assets/menu-food/extra-jalapeno.webp';
import webp18 from '../assets/menu-food/extra-tux-sauce.webp';
import webp19 from '../assets/menu-food/extra-bun.webp';
import webp20 from '../assets/menu-food/extra-pickle.webp';
import webp21 from '../assets/menu-food/extra-mozarella.webp';
import webp22 from '../assets/menu-food/extra-tux-hawawshi-sauce.webp';
import webp23 from '../assets/menu-food/extra-sauce-selection.webp';
import webp24 from '../assets/menu-food/single-tux-burger.webp';
import webp25 from '../assets/menu-food/double-tux-burger.webp';
import webp26 from '../assets/menu-food/triple-tux-burger.webp';
import webp27 from '../assets/menu-food/tux-quatro.webp';
import webp28 from '../assets/menu-food/johnnys.webp';
import webp29 from '../assets/menu-food/single-tuxify.webp';
import webp31 from '../assets/menu-food/triple-tuxify.webp';
import webp32 from '../assets/menu-food/quatro-tuxify.webp';
const approvedById: Readonly<Record<string, { slug: string; url: string; webp?: string }>> = {
  '19964d60-21a0-5fb3-8e2d-c4ff1b104367': { slug: 'classic-hawawshi', url: image0, webp: webp0 },
  '91cc63aa-d5f5-5c96-a2c6-3fb31d27d6a8': { slug: 'tux-hawawshi', url: image1, webp: webp1 },
  '1d272aee-3b94-5e0a-898a-007a60121f60': { slug: 'water', url: image2, webp: webp2 },
  'e9f5e8f1-b4a2-54db-b3ca-b9b2609f0299': { slug: 'classic-fries', url: image3, webp: webp3 },
  '3eb059e6-fc37-5307-9958-ae2f96fe87a1': { slug: 'cheese-fries', url: image4, webp: webp4 },
  '6dd049b4-adb6-575d-a14d-fab6e2fb9a33': { slug: 'chili-fries', url: image5, webp: webp5 },
  '6f7f8eb9-bdfa-586e-8858-9fc414900186': { slug: 'tux-fries', url: image6, webp: webp6 },
  '02a78302-1db6-5a6b-a1f8-29143d4f95e6': { slug: 'doppy-fries', url: image7, webp: webp7 },
  'e1a78050-eb0d-5ea7-bd3e-6a659e3a5421': { slug: 'extra-tux-fries', url: image8, webp: webp8 },
  'fdb4cc09-a960-5ed1-8374-3e37a0e01857': { slug: 'extra-doppy-fries', url: image9, webp: webp9 },
  'a9ec16ef-1b5f-52fa-8062-c21742ede016': { slug: 'extra-wedges', url: image10, webp: webp10 },
  '71712668-776b-5abc-a067-23581a97b46a': {
    slug: 'extra-smashed-patty',
    url: image11,
    webp: webp11,
  },
  'ea9e484b-b601-5906-94b6-0bb1b45891b9': { slug: 'extra-bacon', url: image12, webp: webp12 },
  '6141f564-c0cb-584c-bcdd-e1fead46f71c': { slug: 'extra-cheese', url: image13, webp: webp13 },
  'bc692aea-e690-53e5-844b-acf727c40d0f': { slug: 'extra-ranch', url: image14, webp: webp14 },
  '2d0ee6eb-9503-525f-80fd-557049be6d74': { slug: 'extra-mushroom', url: image15, webp: webp15 },
  'a0f45823-99c2-5271-995b-79aac2599365': {
    slug: 'extra-caramelized-onion',
    url: image16,
    webp: webp16,
  },
  '87ce3859-f50c-514a-96cb-510c729a1b46': { slug: 'extra-jalapeno', url: image17, webp: webp17 },
  '152586f0-728a-54cc-a451-e5e993be14f6': { slug: 'extra-tux-sauce', url: image18, webp: webp18 },
  'af02f2b2-dd38-5ee7-bffd-f35fa3dec1ba': { slug: 'extra-bun', url: image19, webp: webp19 },
  '78a0c8e5-8ef5-5c3e-8c40-8c4934880680': { slug: 'extra-pickle', url: image20, webp: webp20 },
  '2b492ea7-7faf-55be-829f-7a75393344d5': { slug: 'extra-mozarella', url: image21, webp: webp21 },
  '23639a0a-3cf6-5dc3-8964-5d5817663b7d': {
    slug: 'extra-tux-hawawshi-sauce',
    url: image22,
    webp: webp22,
  },
  '82192675-56a7-5dbe-a955-d33983ef87ea': {
    slug: 'extra-sauce-selection',
    url: image23,
    webp: webp23,
  },
  '91a8852a-1481-5a9c-a507-0b4f43ce8142': { slug: 'single-tux-burger', url: image24, webp: webp24 },
  '105132ac-a954-5eb6-88cd-48638f660b37': { slug: 'double-tux-burger', url: image25, webp: webp25 },
  'e3ab3789-689f-597c-8e91-da968509d97e': { slug: 'triple-tux-burger', url: image26, webp: webp26 },
  'd577eb43-16f7-595a-ac06-9d3c86a8f7e8': { slug: 'tux-quatro', url: image27, webp: webp27 },
  '55405c76-658a-5122-b8c4-e1d43dc3a201': { slug: 'johnnys', url: image28, webp: webp28 },
  'cd450b18-1e33-53ad-8c03-aa60ac6a4b2b': { slug: 'single-tuxify', url: image29, webp: webp29 },
  '352b11c1-16be-5ef3-99fc-f7f4e597d75d': { slug: 'double-tuxify', url: image30, webp: heroWebp },
  '09c91a57-67d5-5f9b-9770-fdd90b2739a9': { slug: 'triple-tuxify', url: image31, webp: webp31 },
  'c768950a-607f-56e4-8736-d20ff191b807': { slug: 'quatro-tuxify', url: image32, webp: webp32 },
};
export const heroPhoto = approvedById['352b11c1-16be-5ef3-99fc-f7f4e597d75d']!.url;
// Same approved photograph, dimensions and crop, encoded for the homepage only.
// Keep the JPEG for older browsers and for the existing Catalog fallback identity.
const heroImageSet = `image-set(url("${heroWebp}") type("image/webp"), url("${heroPhoto}") type("image/jpeg"))`;
export function homeHeroAsset() {
  const modern = typeof CSS !== 'undefined' && CSS.supports('background-image', heroImageSet);
  return modern
    ? { background: heroImageSet, preload: heroWebp, type: 'image/webp' }
    : { background: `url("${heroPhoto}")`, preload: heroPhoto, type: 'image/jpeg' };
}
export function approvedPhotoFor(product: {
  id: string;
  slug: string;
  image_url?: string;
}): string | undefined {
  if (product.image_url) return product.image_url;
  const match = approvedById[product.id];
  return match?.slug === product.slug ? match.url : undefined;
}

/** WebP is an optional smaller encoding of the exact approved editorial photograph.
 * The original URL is always available to older browsers. A catalog URL is authoritative.
 */
export function approvedPhotoSourcesFor(product: {
  id: string;
  slug: string;
  image_url?: string;
}): { jpeg: string; webp?: string } | undefined {
  if (product.image_url) return { jpeg: product.image_url };
  const match = approvedById[product.id];
  if (match?.slug !== product.slug) return undefined;
  return { jpeg: match.url, ...(match.webp ? { webp: match.webp } : {}) };
}
