import 'dotenv/config';
import { realpathSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const { SHOPIFY_STORE, SHOPIFY_ACCESS_TOKEN } = process.env;
const ENDPOINT = `https://${SHOPIFY_STORE}/admin/api/2026-10/graphql.json`;

if (!SHOPIFY_ACCESS_TOKEN) {
  console.error('No access token found. Run: node auth.js');
  process.exit(1);
}

// --- GraphQL helper ---

export async function query(graphql, variables = {}) {
  const res = await fetch(ENDPOINT, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'X-Shopify-Access-Token': SHOPIFY_ACCESS_TOKEN,
    },
    body: JSON.stringify({ query: graphql, variables }),
  });
  const json = await res.json();
  if (json.errors) {
    console.error('GraphQL errors:', JSON.stringify(json.errors, null, 2));
    process.exit(1);
  }
  return json.data;
}

// --- Products ---

async function listProducts() {
  const data = await query(`{
    products(first: 50) {
      nodes {
        id
        title
        status
        totalInventory
        variants(first: 5) {
          nodes { id title price }
        }
      }
    }
  }`);
  const products = data.products.nodes;
  if (!products.length) return console.log('No products found.');
  for (const p of products) {
    console.log(`\n${p.title} (${p.status})`);
    console.log(`  ID: ${p.id}`);
    console.log(`  Inventory: ${p.totalInventory}`);
    for (const v of p.variants.nodes) {
      console.log(`  Variant: ${v.title} — $${v.price}`);
    }
  }
}

async function createProduct(title, price) {
  const data = await query(`
    mutation($product: ProductCreateInput!) {
      productCreate(product: $product) {
        product {
          id
          title
          variants(first: 1) { nodes { id } }
        }
        userErrors { field message }
      }
    }
  `, { product: { title } });
  const result = data.productCreate;
  if (result.userErrors.length) {
    console.error('Errors:', result.userErrors);
    return;
  }
  const { product } = result;
  console.log(`Created: ${product.title} (${product.id})`);

  // productCreate can't set a price, so set it on the default variant it creates
  const priceData = await query(`
    mutation($productId: ID!, $variants: [ProductVariantsBulkInput!]!) {
      productVariantsBulkUpdate(productId: $productId, variants: $variants) {
        userErrors { field message }
      }
    }
  `, {
    productId: product.id,
    variants: [{ id: product.variants.nodes[0].id, price }],
  });
  const priceErrors = priceData.productVariantsBulkUpdate.userErrors;
  if (priceErrors.length) {
    console.error('Product created, but setting the price failed:', priceErrors);
  }
}

async function deleteProduct(id) {
  const gid = id.startsWith('gid://') ? id : `gid://shopify/Product/${id}`;
  const data = await query(`
    mutation($input: ProductDeleteInput!) {
      productDelete(input: $input) {
        deletedProductId
        userErrors { field message }
      }
    }
  `, { input: { id: gid } });
  const result = data.productDelete;
  if (result.userErrors.length) {
    console.error('Errors:', result.userErrors);
  } else {
    console.log(`Deleted: ${result.deletedProductId}`);
  }
}

// --- Collections ---

async function listCollections() {
  const data = await query(`{
    collections(first: 50) {
      nodes {
        id
        title
        productsCount { count }
      }
    }
  }`);
  const collections = data.collections.nodes;
  if (!collections.length) return console.log('No collections found.');
  for (const c of collections) {
    console.log(`\n${c.title}`);
    console.log(`  ID: ${c.id}`);
    console.log(`  Products: ${c.productsCount.count}`);
  }
}

async function createCollection(title) {
  const data = await query(`
    mutation($input: CollectionInput!) {
      collectionCreate(input: $input) {
        collection { id title }
        userErrors { field message }
      }
    }
  `, { input: { title } });
  const result = data.collectionCreate;
  if (result.userErrors.length) {
    console.error('Errors:', result.userErrors);
  } else {
    console.log(`Created: ${result.collection.title} (${result.collection.id})`);
  }
}

async function addProductToCollection(collectionId, productId) {
  const cid = collectionId.startsWith('gid://') ? collectionId : `gid://shopify/Collection/${collectionId}`;
  const pid = productId.startsWith('gid://') ? productId : `gid://shopify/Product/${productId}`;
  const data = await query(`
    mutation($id: ID!, $productIds: [ID!]!) {
      collectionAddProducts(id: $id, productIds: $productIds) {
        collection { id title }
        userErrors { field message }
      }
    }
  `, { id: cid, productIds: [pid] });
  const result = data.collectionAddProducts;
  if (result.userErrors.length) {
    console.error('Errors:', result.userErrors);
  } else {
    console.log(`Added product to ${result.collection.title}`);
  }
}

// --- CLI ---

const [,, resource, action, ...args] = process.argv;

function parseArgs(args) {
  const parsed = {};
  for (let i = 0; i < args.length; i++) {
    if (args[i].startsWith('--')) {
      parsed[args[i].slice(2)] = args[i + 1];
      i++;
    } else {
      parsed._positional = parsed._positional || [];
      parsed._positional.push(args[i]);
    }
  }
  return parsed;
}

const opts = parseArgs(args);

const commands = {
  products: {
    list: () => listProducts(),
    create: () => createProduct(opts.title, opts.price || '0'),
    delete: () => deleteProduct(opts._positional?.[0]),
  },
  collections: {
    list: () => listCollections(),
    create: () => createCollection(opts.title),
    'add-product': () => addProductToCollection(opts._positional?.[0], opts._positional?.[1]),
  },
};

// Only run the CLI when called directly, not when query() is imported
const isMain = process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url);
const cmd = commands[resource]?.[action];

if (isMain && !cmd) {
  console.log(`
Usage:
  node shopify.js products list
  node shopify.js products create --title "Ring" --price 49.99
  node shopify.js products delete <id>
  node shopify.js collections list
  node shopify.js collections create --title "Rings"
  node shopify.js collections add-product <collection-id> <product-id>
  `);
  process.exit(0);
}

if (isMain) cmd();
