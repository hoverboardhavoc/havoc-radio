// When the server task may send: a send leaves up to TCP_SND_BUF in flight until the client acknowledges it, so a
// send of more than kSmall bytes waits while the free heap is under kLow, kStepMs at a time, up to kMaxWaitMs; then
// the connection is closed with a reset instead of sending, which frees what it holds. The event push skips a stream
// instead of waiting. Pure: compiled into the firmware and the host tests.
#pragma once
#include <cstddef>
#include <cstdint>

namespace web::heap {

constexpr size_t kSmall = 512;
constexpr uint32_t kLow = 8 * 1024;
constexpr uint32_t kStepMs = 20;
constexpr uint32_t kMaxWaitMs = 2000;

// What the sender does with a send of len bytes, with freeHeap bytes free and waitedMs waited so far: send it, wait
// another step, or close the connection.
enum class Act { Send, Wait, Close };
constexpr Act act(size_t len, uint32_t freeHeap, uint32_t waitedMs) {
    if (len <= kSmall || freeHeap >= kLow) return Act::Send;
    return waitedMs < kMaxWaitMs ? Act::Wait : Act::Close;
}

// True when the event push leaves an event of len bytes pending instead of sending it now.
constexpr bool skip(size_t len, uint32_t freeHeap) { return act(len, freeHeap, 0) != Act::Send; }

}  // namespace web::heap
