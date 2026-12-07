#include "streams.h"

#include "heap_wait.h"

namespace web {

bool Streams::add(int fd) {
    remove(fd);
    if (full()) return false;
    fd_[n_] = fd;
    skips_[n_] = 0;
    pending_[n_++] = kAll;
    return true;
}

bool Streams::remove(int fd) {
    for (int i = 0; i < n_; i++) {
        if (fd_[i] != fd) continue;
        for (n_--; i < n_; i++) {
            fd_[i] = fd_[i + 1];
            skips_[i] = skips_[i + 1];
            pending_[i] = pending_[i + 1];
        }
        return true;
    }
    return false;
}

void Streams::mark(uint8_t events) {
    for (int i = 0; i < n_; i++) pending_[i] |= events;
}

void Streams::push(Out& out) {
    const int n = n_;
    bool taking[kMax], failed[kMax];
    size_t left[kMax];
    for (int i = 0; i < n; i++) {
        taking[i] = out.writable(fd_[i]);
        failed[i] = false;
        left[i] = budget_;
    }
    const int first = turn_;
    turn_ = (turn_ + 1) % kEvents;
    for (int k = 0; k < kEvents; k++) {
        const uint8_t e = static_cast<uint8_t>(1 << ((first + k) % kEvents));
        bool built = false;
        size_t size = 0;
        for (int i = 0; i < n; i++) {
            if (!taking[i] || failed[i] || !(pending_[i] & e)) continue;
            if (!built) {
                size = out.build(e);
                built = true;
            }
            // The first event of a push always goes, so a stream is never stuck behind one too large.
            if (size > left[i] && left[i] < budget_) continue;
            // Short of memory: the event waits for a later push rather than the server task for the heap.
            if (heap::skip(size, out.freeHeap())) continue;
            if (!out.send(fd_[i])) {
                failed[i] = true;
                continue;
            }
            pending_[i] = static_cast<uint8_t>(pending_[i] & ~e);
            left[i] = size < left[i] ? left[i] - size : 0;
        }
    }
    int drop[kMax], nDrop = 0;
    for (int i = 0; i < n; i++) {
        if (taking[i] && !failed[i])
            skips_[i] = 0;
        else if (failed[i] || ++skips_[i] >= kMaxSkips)
            drop[nDrop++] = fd_[i];
    }
    for (int k = 0; k < nDrop; k++) {
        remove(drop[k]);
        out.close(drop[k]);
    }
}

}  // namespace web
