export const Block = {
  Air: 0,
  Grass: 1,
  Dirt: 2,
  Stone: 3,
  Sand: 4,
  Log: 5,
  Leaves: 6,
  Planks: 7,
  Bedrock: 8,
} as const;

export type Block = (typeof Block)[keyof typeof Block];
export type PlaceableBlock = Exclude<Block, typeof Block.Air | typeof Block.Bedrock>;

export const BLOCK_PALETTE: readonly { id: PlaceableBlock; name: string; color: string }[] = [
  { id: Block.Grass, name: 'Трава', color: '#72a843' },
  { id: Block.Dirt, name: 'Земля', color: '#886047' },
  { id: Block.Stone, name: 'Камень', color: '#858886' },
  { id: Block.Sand, name: 'Песок', color: '#d7c487' },
  { id: Block.Log, name: 'Бревно', color: '#775235' },
  { id: Block.Leaves, name: 'Листва', color: '#4d813e' },
  { id: Block.Planks, name: 'Доски', color: '#b38b55' },
];

export function isBlock(value: unknown): value is Block {
  return typeof value === "number" && Number.isInteger(value) && value >= Block.Air && value <= Block.Bedrock;
}

export function isPlaceableBlock(value: unknown): value is PlaceableBlock {
  return isBlock(value) && value !== Block.Air && value !== Block.Bedrock;
}
