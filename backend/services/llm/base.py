from abc import ABC, abstractmethod


class LLMProvider(ABC):
    @abstractmethod
    async def complete(self, system: str, user: str) -> str:
        pass

    @abstractmethod
    async def list_models(self) -> list[str]:
        pass
