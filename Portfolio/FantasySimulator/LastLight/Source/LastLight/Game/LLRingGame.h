#pragma once
#include "CoreMinimal.h"
#include "Game/LLGameMode.h"
#include "Game/LLRingWorld.h"
#include "Rules/LLRaid.h"
#include "Rules/LLRing.h"
#include "LLRingGame.generated.h"

class ALLLamp; class ALLCart; class ALLSpider;

/**
 * 관문 G4 첫 고리. 이레 동안 길 넷에 등을 세운다. 낮에는 세우고, 해 질 녘에는 어느 길을 켤지 고르고, 저녁에는 이어진 구역 사람과 먹고, 밤에는 일이 난다.
 * 규칙은 FLLRing 에 있다. 여기서는 장소, 시간, 구역 놀이(종, 사슴, 나루 신호, 숲)를 다룬다.
 */
UCLASS()
class LASTLIGHT_API ALLRingGame : public ALLGameMode
{
	GENERATED_BODY()
public:
	virtual void Tick(float Dt) override;
	virtual void Use() override;
	virtual void RaiseLight() override;
	virtual void Number(int32 I) override;
	virtual void Cover() override;
	virtual FString Prompt() const override;
	virtual FString Notebook() const override;
	virtual FString Choices() const override;
	virtual FString Caption() const override;

	enum class EPhase : uint8 { Morning, Raid, Day, Dusk, Dinner, Night, Market, Over };
	EPhase Phase = EPhase::Morning;
	FLLRing Rules;
	FLLRaid Raid;
	LLRingMap::FBuilt Ring;
	UPROPERTY() TArray<TObjectPtr<ALLLamp>> Lamps;   // 길 r 의 등 i 는 r*16+i
	UPROPERTY() TObjectPtr<ALLCart> Cart;
	UPROPERTY() TObjectPtr<ALLSpider> Spider;
	TArray<TWeakObjectPtr<AActor>> Deer;
	TArray<TWeakObjectPtr<ALLFigure>> Porters, Voices;
	TWeakObjectPtr<ALLFigure> Thing, Guard, Guide;
	FVector BellAt[2];
	bool bAskDeoksan = false, bWantAsk = false, bLoaded = false, bDeerDone = false, bFerryDone = false, bGuided = false;
	int32 JoinedOn[FLLRing::Roads] = {0, 0, 0, 0};    // 그 길이 처음 이어진 날
	float DayLeft = 0, DayLen = 540;

	ALLLamp* LampAt(int32 R, int32 I) const { return Lamps.IsValidIndex(R * FLLRing::Slots + I) ? Lamps[R * FLLRing::Slots + I].Get() : nullptr; }
	/** 손이 닿는 등 자리. 없으면 (-1,-1) */
	FIntPoint Site() const;
	bool PlayOk(int32 R) const;                   // 그 길의 막힌 자리에 세울 수 있다
	bool BellRings() const;
	bool InPenAll() const;
	FVector Pile() const { return FVector(330, 420, 0); }
	const TArray<FString>& Guests() const { return Seats; }
	TArray<FString> SoeunCalls() const;
	int32 AimedVoice() const;
	bool CanStrip() const;
	bool CanHook() const;
	int32 PorterHere() const;
	FVector SafeSpot(const FVector& From) const;
	TArray<FLLLine> LinesOf(const FString& W) const;
	bool IsOutside() const;
	FLLRing::FHollow* Hollow();
	bool IsStiff() const { return Stiff > 0; }
	FLLRing::ENight NightKind = FLLRing::ENight::None;
	int32 GuideAt = 0;
	FString Focus() const { return FocusPerson(); }

protected:
	virtual void NewRun(int32 Seed) override;
	virtual void SaveJournal() override;
	virtual LLWorld::FLand Land() const override;

private:
	bool Holds(const FString& If, bool bFirst = false) const;
	void Tell(const FString& Key, TFunction<void()> Then = nullptr, bool bFilter = true);
	void Arrive(const FString& Title, const FString& Note, const TArray<FString>& Who, TFunction<void()> Then);
	void Seat(const FString& Who, int32 I);
	void ShowLamps(bool bInstant);
	bool Load();
	void StartMorning(const TArray<int32>& Fell);
	void StartDay();
	void EndDay(bool bFell);
	void StartDusk();
	void StartDinner(const TArray<int32>& New);
	void StartNight();
	void EndNight(bool bFell);
	void NextMorning();
	void StartRaid();
	void StartBells();
	void EndRaid(bool bFell);
	void StartMarket();
	void Finish();
	void ShowSummary();
	void Zones(float Dt);
	void TickDay(float Dt);
	void TickHunt(float Dt);
	void TickSoeun(float Dt);
	void TickRaid(float Dt);
	void SpawnZonePeople();
	void SpawnDeer();
	bool NearTo(const FVector& P, float Range) const;
	bool Facing(const FVector& P, float Dot) const;
	FString Who(const FLLRing::FHollow& H) const { return H.Who; }

	TMap<FString, TArray<FLLLine>> Book;
	TArray<FString> Seats;
	TSet<FString> Public;
	TArray<double> Flares;                        // 나루에서 등을 든 때
	int32 Seed = 0, LastRing = -1, ForestWarn = 0;
	float Stiff = 0, WalkWait = 0, Stun = 0, ChargeWait = 0, GuardWait = 0, SpiderAway = 0, RingShow = 0, BellClock = 0, Forest = 0, Whistle = 0, BirdShow = 0, Spread = -1;
	float RingLeft[2] = {2, 3.5f};
	bool bGuardHurt = false, bRope = false, bDuskWarned = false, bBellWas = false, bSunk = false;
	float LastSway = -1;
	FVector SpreadFrom = FVector::ZeroVector;
};
