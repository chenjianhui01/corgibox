#include <stdint.h>
#include <stdbool.h>
#include <stddef.h>
void *cb_gif_start(int32_t fd, size_t width, size_t height);
bool cb_gif_frame(void *encoder, const void *bgra, size_t stride, uint64_t elapsed_ms);
uint64_t cb_gif_close(void *encoder, uint64_t elapsed_ms, bool save);
void cb_gif_hint(void *encoder, size_t left, size_t top, size_t right, size_t bottom);
uint32_t cb_gif_emitted(const void *encoder);
