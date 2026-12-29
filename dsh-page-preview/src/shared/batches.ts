/* 只读元数据与源码扫描（方案 §5.1）。限制并发并保持输出顺序。 */
export async function mapBatches<T, R>(values: readonly T[], read: (value: T) => Promise<R>, size = 16): Promise<R[]> {
  const results: R[] = []
  for (let i = 0; i < values.length; i += size) {
    results.push(...await Promise.all(values.slice(i, i + size).map(read)))
  }
  return results
}
