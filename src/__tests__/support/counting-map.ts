/** A Map that counts the entries its iterations visit, to prove a walk stops early. */
export class CountingMap<K, V> extends Map<K, V> {
  public visited = 0;

  public override [Symbol.iterator](): MapIterator<[K, V]> {
    const iterator: MapIterator<[K, V]> = super[Symbol.iterator]();
    const next = iterator.next.bind(iterator);

    iterator.next = () => {
      const result = next();

      if (result.done !== true) {
        this.visited += 1;
      }

      return result;
    };

    return iterator;
  }
}
